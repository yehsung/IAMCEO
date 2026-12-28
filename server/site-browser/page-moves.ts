// 0.5.0: 끌기와 손잡이에 쓰는, 화면 안에서 도는 코드. 바깥의 이름을 쓰지 않는다. 사이트와 떨어진 세계에서 돈다.

export interface Spot { x: number; y: number; width: number; height: number; /** 보이는 화면의 크기. */ wide: number; tall: number }
export interface Slider { from: { x: number; y: number }; to: { x: number; y: number }; knob: { x: number; y: number }; text: string; now: string }
/* eslint-disable */
/** 끌 수 있는 것과 그 번호. 같은 것은 다시 읽어도 번호가 같다. 지도처럼 글이 없거나 화면만큼 큰 것은 넣지 않는다. */
export function pageGrabs(): string[] {
  const win = window as any, doc = document as any, world = globalThis as any;
  if (win.top !== win) return [];
  const kept = (world.__iamceoGrabs ??= { n: 0, ids: new WeakMap(), at: new Map() }), out: { id: number; text: string }[] = [], all = [...doc.querySelectorAll("*")], cursor = all.length < 8_000;
  kept.at.clear();
  const hold = (el: any) => /^(?:grab|move|-webkit-grab)$/.test(win.getComputedStyle(el).cursor);
  for (const el of all) {
    if (el.getAttribute("draggable") !== "true" && !(cursor && el.clientWidth > 8 && el.clientHeight > 8 && hold(el) && !(el.parentElement && hold(el.parentElement)))) continue;
    if (el.getAttribute("role") === "slider" || el.closest('[draggable="true"]') !== el && el.closest('[draggable="true"]')) continue;
    const box = el.getBoundingClientRect(), text = String(el.getAttribute("aria-label") || el.innerText || el.title || el.querySelector("img")?.alt || "").replace(/\s+/g, " ").trim();
    if (!text || box.width < 4 || box.height < 4 || box.width * box.height > win.innerWidth * win.innerHeight / 3 || win.getComputedStyle(el).visibility === "hidden") continue;
    if (!kept.ids.has(el)) kept.ids.set(el, ++kept.n);
    const id = kept.ids.get(el);
    kept.at.set(id, el); out.push({ id, text });
    if (out.length >= 200) break;
  }
  return out.sort((a, b) => a.id - b.id).map(({ id, text }) => `[g${id}] ${text.slice(0, 80)}`);
}
/** 끌 것이나 놓을 곳을 화면에 보이게 하고 그 자리를 준다. which 는 g 번호나 화면의 글. 없으면 null, 같은 글이 여럿이면 그 수. */
export function pageSpot(which: string, scroll: boolean): Spot | number | null {
  const win = window as any, doc = document as any, world = globalThis as any, flat = (text: unknown) => String(text ?? "").replace(/\s+/g, "").toLowerCase();
  const g = /^\[?g(\d+)\]?$/.exec(which.trim());
  let el: any = null;
  if (g) el = world.__iamceoGrabs?.at.get(Number(g[1])) ?? null;
  else {
    const want = flat(which), seen = (one: any) => { const box = one.getBoundingClientRect(); return box.width > 1 && box.height > 1 && win.getComputedStyle(one).visibility !== "hidden"; }, said = (one: any) => flat(one.innerText || one.getAttribute("aria-label"));
    if (!want) return null;
    const all = [...doc.body.querySelectorAll("*")].filter((one: any) => !/^(?:script|style|option|template)$/.test(one.localName) && (flat(one.textContent).includes(want) || flat(one.getAttribute("aria-label")).includes(want)) && seen(one) && said(one).includes(want));
    const inner = all.filter((one: any) => !all.some((two: any) => two !== one && one.contains(two))), exact = inner.filter((one: any) => said(one) === want), found = exact.length ? exact : inner;
    if (found.length > 1) return found.length;
    el = found[0] ?? null;
  }
  if (!el?.isConnected) return null;
  if (scroll) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, width: box.width, height: box.height, wide: win.innerWidth, tall: win.innerHeight };
}
/** 끄는 것을 화면이 받는지 듣는다. 사이트가 dragover 를 막아야(preventDefault) 놓을 수 있다. 마지막 것이 받아졌으면 true, 아니면 false, 이 문서에 오지 않았으면 null. */
export function pageAccepts(start: boolean): boolean | null {
  const win = window as any, world = globalThis as any;
  if (!world.__iamceoOver) { world.__iamceoOver = { event: null }; win.addEventListener("dragover", (event: any) => { world.__iamceoOver.event = event; }, true); }
  const last = world.__iamceoOver.event;
  if (start) world.__iamceoOver.event = null;
  return last ? !!last.defaultPrevented : null;
}
/** 글이 놓는 칸이 아니라 그 칸의 제목일 때, 제목 뒤에 딸린 칸들의 자리. 가까운 것부터. 같은 꼴로 늘어선 것(옆 칸)까지는 가지 않는다. */
export function pageBeside(which: string, x: number, y: number): { x: number; y: number }[] {
  const win = window as any, doc = document as any, world = globalThis as any, out: { x: number; y: number }[] = [], g = /^\[?g(\d+)\]?$/.exec(which.trim());
  let one: any = g ? world.__iamceoGrabs?.at.get(Number(g[1])) : doc.elementFromPoint(x, y);
  const kind = (el: any) => `${el.localName}.${el.className}`;
  for (let up = 0; one && one !== doc.body && up < 5; up++, one = one.parentElement) {
    const near = [...(one.parentElement?.children ?? [])].filter((el: any) => el !== one);
    if (near.length && near.filter((el: any) => kind(el) === kind(one) && Math.abs(el.clientWidth - one.clientWidth) < 4 && el.clientHeight > 40).length) break;
    const at = [...one.parentElement?.children ?? []].indexOf(one), all = [...one.parentElement?.children ?? []];
    for (const el of all.slice(at + 1)) {
      // 놓는 칸이 여럿 든 묶음이면 어느 칸인지 알 수 없다. 끌 수 있는 카드가 여럿인 것은 칸 하나다.
      const inside = [...el.children].filter((one: any) => one.getAttribute("draggable") !== "true" && one.clientHeight > 40), kinds = inside.map(kind);
      if (new Set(kinds).size < kinds.length) continue;
      const box = el.getBoundingClientRect(), left = Math.max(0, box.left), right = Math.min(win.innerWidth, box.right), top = Math.max(0, box.top), bottom = Math.min(win.innerHeight, box.bottom);
      if (right - left > 20 && bottom - top > 20) out.push({ x: (left + right) / 2, y: (top + bottom) / 2 });
      if (out.length >= 6) return out;
    }
  }
  return out;
}
/** 이 자리의 손잡이. 손잡이가 아니면 null. 자리를 주지 않으면 앞서 잡은 것의 지금 모습. */
export function pageSlider(x?: number, y?: number): Slider | null {
  const win = window as any, doc = document as any, world = globalThis as any, of = 'input[type="range"], [role="slider"]';
  if (x !== undefined) { const at = (doc.elementsFromPoint(x, y) as any[]).find((one) => one.closest(of) || one.shadowRoot); world.__iamceoSlider = at?.closest(of) ?? at?.shadowRoot?.elementFromPoint(x, y)?.closest(of) ?? null; }
  const el = world.__iamceoSlider;
  if (!el?.isConnected) return null;
  const range = el.localName === "input", box = el.getBoundingClientRect(), upright = el.getAttribute("aria-orientation") === "vertical" || range && box.height > box.width * 1.5;
  // 끄는 길: 손잡이보다 훨씬 긴, 가장 가까운 바깥 것.
  let rail = el;
  if (!range) { const long = (one: any) => { const b = one.getBoundingClientRect(); return upright ? b.height > box.height * 3 : b.width > box.width * 3; }; while (rail.parentElement && !long(rail)) rail = rail.parentElement; }
  const b = rail.getBoundingClientRect(), mid = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const from = upright ? { x: mid.x, y: b.bottom } : { x: b.left, y: mid.y }, to = upright ? { x: mid.x, y: b.top } : { x: b.right, y: mid.y };
  let knob = mid;
  if (range) { const min = Number(el.min || 0), max = Number(el.max || 100), part = max > min ? (Number(el.value) - min) / (max - min) : 0; knob = { x: upright ? mid.x : from.x + 8 + (to.x - from.x - 16) * part, y: upright ? from.y - 8 + (to.y - from.y + 16) * part : mid.y }; }
  return { from, to, knob, text: String(el.getAttribute("aria-valuetext") || (range ? el.value : "") || ""), now: String((range ? el.value : el.getAttribute("aria-valuenow")) ?? "") };
}
/* eslint-enable */
