// 0.5.0: 끌기·손잡이·올리기·되묻는 창·쪽 넘기기에서 team.ts 가 쓰는 판단. 화면과 데몬을 모르는 순수한 것이 대부분이다.
//
// 지키는 것
// - 올리기는 작업 폴더 안의 보통 파일만 한다. 웹 글에 속은 AI 가 이 Mac 의 비밀을 밖으로 보내는 길이 된다: 숨은 파일과 열쇠 파일은 작업 폴더 안이라도 올리지 않는다.
// - 되묻는 창에는 적어 둔 답만 차례로 한다. 적어 두지 않은 물음은 확인하지 않는다.
// - 쪽 넘기기는 넘기는 단추로 보이는 것만 되풀이해 누른다. 신청이나 삭제 단추를 여러 번 누르는 길이 되지 않는다.
import { realpathSync, statSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import type { PageLine } from "./page-text.ts";
import { pageSlider } from "./page-moves.ts";
import type { Tab, TabFrame } from "./tab.ts";

export const UPLOAD = { files: 10, bytes: 200 * 1024 * 1024 } as const;
const KEYS = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials|secrets?)(?:\.|$)|\.(?:pem|key|p8|p12|pfx|keystore|jks|kdbx|mobileprovision)$/i;
/** 올려도 되는 파일이면 그 진짜 자리, 아니면 까닭. */
export function uploadable(cwd: string, raw: string): { path: string; bytes: number } | string {
  let root: string, path: string, info: ReturnType<typeof statSync>;
  try { root = realpathSync(cwd); path = realpathSync(resolve(cwd, raw)); info = statSync(path); } catch { return `파일이 없다: ${raw}`; }
  if (!path.startsWith(root + sep)) return `작업 폴더 밖의 파일은 올리지 않는다: ${raw}`;
  if (!info!.isFile()) return `파일이 아니다: ${raw}`;
  const parts = path.slice(root.length + 1).split(sep), work = parts[0] === ".iamceo" && parts[1] === "work";
  if (parts.slice(work ? 2 : 0).some(part => part.startsWith(".")) || KEYS.test(basename(path))) return `비밀이 들어 있을 수 있는 파일이라 올리지 않는다: ${raw}`;
  return { path, bytes: Number(info!.size) };
}

const YES = /^(?:확인|예|네|ok|yes)$/i, NO = /^(?:취소|아니오|아니요|cancel|no)$/i, ASKS_SECRET = /비밀\s*번호|인증\s*번호|카드\s*번호|password|passcode|\botp\b|\bpin\b/i;
/** 되묻는 창에 할 답. told 는 AI 가 이 차례에 적어 둔 것. */
export function dialogReply(kind: "confirm" | "prompt", said: string, told: string | undefined, accept: boolean): { ok: boolean; text?: string; note: string } {
  const asked = `사이트가 "${said}" 라고 되물어`;
  if (told === undefined) return accept ? { ok: true, note: `${asked} 확인을 눌렀다` } : { ok: false, note: `${asked} 취소했다. 대표가 시킨 일이 맞으면 answers 에 창마다 할 답을 차례로 적어 다시 누른다(예: ["확인", "취소", "적을 글"]. 모두 확인이면 accept: true)` };
  const word = told.trim();
  if (YES.test(word)) return { ok: true, note: `${asked} 확인을 눌렀다` };
  if (NO.test(word)) return { ok: false, note: `${asked} 적어 둔 대로 취소를 눌렀다` };
  if (kind !== "prompt") return { ok: false, note: `${asked} 취소했다. 글을 적는 창이 아니다. 확인이나 취소로 답한다` };
  if (ASKS_SECRET.test(said)) return { ok: false, note: `${asked} 취소했다. 비밀번호나 인증번호는 적지 않는다` };
  return { ok: true, text: told, note: `${asked} "${told.slice(0, 100)}" 라고 적고 확인을 눌렀다` };
}

// ---- 손잡이 ----
const flat = (text: string): string => text.replace(/[\s,]+/g, "").toLowerCase(), numbers = (text: string): number[] => (text.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
const signed = (text: string): number[] => { const n = numbers(text); return /^\s*[-−]/.test(text) && n.length ? [-n[0]!, ...n.slice(1)] : n; };
const order = (a: readonly number[], b: readonly number[]): number => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return Math.sign(d); } return 0; };
/** 손잡이를 끌어 값을 맞춘다. 맞으면 "", 아니면 어디까지 했는지. */
export async function slide(tab: Tab, frame: TabFrame, at: { x: number; y: number }, goal: string): Promise<string> {
  const first = await tab.run(frame, pageSlider, at.x, at.y);
  if (!first) return "손잡이가 아니다";
  const look = async () => { await Bun.sleep(20); return await tab.run(frame, pageSlider) ?? first; };
  const hit = (one: { text: string; now: string }) => flat(one.text) === flat(goal) || flat(one.now) === flat(goal), shown = (one: { text: string; now: string }) => one.text || one.now;
  const want = signed(goal);
  if (hit(first)) return "";
  if (!want.length) return `맞출 값에 숫자가 없다. 지금 값은 "${shown(first)}" 이다`;
  // 글에 숫자가 없는 손잡이(보통, 크게)는 셀 수 있는 값으로 본다.
  const value = (one: { text: string; now: string }) => { const said = signed(one.text); return said.length === want.length ? said : signed(one.now); };
  const { from, to } = first, spot = (part: number) => ({ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part });
  let now = first, done = false;
  await tab.mouse("mouseMoved", first.knob, false); await tab.mouse("mousePressed", first.knob);
  try {
    const move = async (part: number) => { await tab.mouse("mouseMoved", spot(part)); now = await look(); return value(now); };
    const low = await move(0), high = await move(1), up = order(high, low) >= 0;
    if (hit(now)) done = true;
    for (let a = 0, b = 1, i = 0; !done && i < 24; i++) {
      const mid = (a + b) / 2, side = order(await move(mid), want);
      if (hit(now) || !side) { done = true; break; }
      if ((side < 0) === up) a = mid; else b = mid;
    }
  } finally { await tab.mouse("mouseReleased", now.knob); }
  // 놓을 때 한 칸 튀거나, 끄는 칸이 값보다 촘촘하지 않은 손잡이는 화살표로 맞춘다.
  for (let i = 0; i < 40; i++) {
    now = await look();
    const side = order(value(now), want);
    if (hit(now) || !side) return "";
    const was = shown(now);
    await tab.key(side < 0 ? "right" : "left");
    if (shown(await look()) === was) break;
  }
  return `"${goal}" 에 맞추지 못했다. 지금 값은 "${shown(await look())}" 이다`;
}

// ---- 쪽 넘기기 ----
const LABEL = /\[(e\d+)\] ((?:(?!\[e\d+\] | \| ).)*)/g;
/** 줄에 있는 누를 것들과 그 이름. */
export function labels(lines: readonly PageLine[]): { n: string; name: string; off: boolean }[] {
  return lines.flatMap(({ text }) => [...text.matchAll(LABEL)].map(m => { const name = m[2]!.replace(/<[^>]*>/g, "").trim(); return { n: m[1]!, off: name.includes("(못 누름)"), name: name.replace(/^(?:단추|탭) /, "").replace(/ ?\((?:못 누름|고름|펼침|접힘|꼭)\)/g, "").trim() }; }));
}
/** 세는 숫자가 바뀌어도 같은 단추로 보는 이름: "더 보기 (20/180)". */
const key = (name: string): string => name.replace(/[\d\s,./()·:~-]+|건|개/g, "").toLowerCase();
const TURNS = /다음|더(?:보기|불러|읽|가져)|계속보기|next|more|older|^[›»>→▶❯]+$/i, ACTS = /결제|구매|주문|신청|제출|저장|삭제|단계|등록|보내|동의|submit|step|pay|buy|order|delete/i;
export interface Turn { name: string; page: number | null; /** 쪽 번호가 늘어선 줄을 따라 한 쪽씩 넘기는 중. */ follow?: boolean }
/** 이어 붙이는 단추(더 보기)인가. 아니면 쪽을 바꾸는 단추다. */
export const appends = (name: string): boolean => /더|more|불러|계속/i.test(key(name));

export interface Pager { now: number | null; links: Map<number, string>; next: string | null; nextName: string }
const SIGNS = /^[‹›«»<>◀▶◁▷←→❮❯…·•|/.~-]+$/, NAV = /^(?:이전|다음|처음|처음으로|마지막|마지막으로|맨|앞|뒤|끝|첫|쪽|페이지|목록|블록|prev|previous|next|first|last|page)$/i, FORTH = /^(?:다음|next|[›>▶▷→❯]+)$/i;
/** 쪽 번호가 늘어선 줄("[e1] ◀ 이전 [e2] 6 · 7 · [e3] 8 [e4] 다음 ▶"). 누를 수 없는 숫자 하나가 지금 쪽이다. 여럿이면 맨 아래 것. */
export function pagerOf(lines: readonly PageLine[]): Pager | null {
  let best: Pager | null = null, group: { links: Map<number, string>; bare: number[]; on: number | null; next: string | null; nextName: string } | null = null;
  const close = () => { if (group?.links.size) best = { now: group.on ?? (group.bare.length === 1 ? group.bare[0]! : null), links: group.links, next: group.next, nextName: group.nextName }; group = null; };
  for (const { text } of lines) {
    const row = { links: new Map<number, string>(), bare: [] as number[], on: null as number | null, next: null as string | null, nextName: "" };
    let ok = !text.includes(" | ") && text.length < 400, link: string | null = null, used = true, last: number | null = null, any = false;
    if (ok) for (const [token] of text.replace(/^- /, "").matchAll(/\[e\d+\]|\([^)]*\)|\d+(?:[,.:]\d+)*|[^\s\d[\]()]+/g)) {
      any = true;
      if (token.startsWith("[")) { link = token.slice(1, -1); used = false; continue; }
      if (token.startsWith("(")) {
        if (token === "(고름)" && last !== null) { row.on = last; row.links.delete(last); }
        else if (token === "(못 누름)") { if (row.next === link) row.next = null; if (last !== null && row.links.get(last) === link) row.links.delete(last); }
        else ok = false;
      } else if (/^\d/.test(token)) {
        if (!/^\d{1,5}$/.test(token)) { ok = false; break; }
        last = Number(token);
        if (link && !used) row.links.set(last, link); else row.bare.push(last);
        used = true;
      } else if (token === "단추" || token === "탭") continue;
      else if (SIGNS.test(token) || NAV.test(token)) { if (link && FORTH.test(token) && !row.next && !(used && last !== null && row.links.get(last) === link)) { row.next = link; row.nextName = token; } if (link && !(SIGNS.test(token) && used)) used = true; }
      else ok = false;
      if (!ok) break;
    }
    if (!ok || !any) { close(); continue; }
    group ??= { links: new Map(), bare: [], on: null, next: null, nextName: "" };
    for (const [n, ref] of row.links) group.links.set(n, ref);
    group.bare.push(...row.bare); group.on ??= row.on;
    if (row.next) { group.next = row.next; group.nextName = row.nextName; }
  }
  close();
  return best;
}
/** 되풀이해 눌러도 되는 단추인가. 숫자면 다음 숫자를 차례로 누른다. */
export function turnOf(name: string): Turn | null {
  const text = name.trim();
  if (/^\d{1,5}$/.test(text)) return { name: text, page: Number(text) };
  const k = key(text);
  return k && k.length <= 16 && TURNS.test(k) && !ACTS.test(k) ? { name: k, page: null } : null;
}
/** 이 화면에서 누를 번호. 없으면 끝이다. 위아래에 둘 있으면 아래 것. '다음'이 다섯 쪽이나 열 쪽씩 건너뛰는 화면이 많아, 쪽 번호가 늘어선 줄이 있으면 바로 다음 숫자를 먼저 누른다. */
export function turnAt(lines: readonly PageLine[], turn: Turn): string | null {
  const all = labels(lines).filter(one => !one.off), named = () => all.filter(one => key(one.name) === turn.name).at(-1)?.n ?? null;
  if (turn.page === null && appends(turn.name)) return named();
  const pager = pagerOf(lines);
  if (pager?.now != null && (turn.follow || turn.page !== null || pager.next !== null && (key(pager.nextName) === turn.name || pager.next === named()))) { turn.follow = true; return pager.links.get(pager.now + 1) ?? pager.next; }
  if (turn.page === null) return named();
  return all.filter(one => one.name.replace(/[\s·|]+$/, "") === String(turn.page)).at(-1)?.n ?? pager?.next ?? null;
}
/** '다음' 한 번에 보이던 쪽 번호를 모두 건너뛰었는가. 지금 쪽을 알 수 없는 화면에서 빠진 쪽을 모두 모았다고 말하지 않게 한다. */
export function leapt(before: readonly PageLine[], after: readonly PageLine[], turn: Turn): boolean {
  if (turn.page !== null || turn.follow || appends(turn.name)) return false;
  const was = [...pagerOf(before)?.links.keys() ?? []], now = [...pagerOf(after)?.links.keys() ?? []];
  return was.length >= 3 && now.length > 0 && Math.min(...now) > Math.max(...was);
}
const bare = (line: PageLine): string => line.text.replace(/\[[eg]\d+\] /g, ""), steady = (line: PageLine): string => bare(line).replace(/^표 \(\d+줄\)/, "표").replace(/\d+/g, "#");
/** 앞 화면에 있고 뒤 화면에 없는 줄. 같은 줄이 여럿이면 수까지 본다. */
const without = (a: readonly PageLine[], b: readonly PageLine[]): PageLine[] => { const left = new Map<string, number>(); for (const line of b) left.set(bare(line), (left.get(bare(line)) ?? 0) + 1); return a.filter(line => { const n = left.get(bare(line)) ?? 0; if (n) left.set(bare(line), n - 1); return !n; }); };
/** 넘긴 화면을 모은다. 이어 붙는 화면(더 보기)은 마지막 것이 모두를 담고, 쪽이 바뀌는 화면은 쪽마다 그 쪽의 줄만 잇는다. 줄은 버리지 않는다: 가려내기 어려우면 두 번 준다. */
export function joinPage(parts: PageLine[][], window: readonly PageLine[], next: readonly PageLine[], turn: Turn): boolean {
  const button = (line: PageLine) => labels([line]).some(one => key(one.name) === turn.name);
  const gone = without(window, next), came = without(next, window);
  if (gone.length <= 3 && came.length > gone.length && gone.every(line => !line.text.includes(" | ") && (button(line) || came.some(one => steady(one) === steady(line))))) { parts[parts.length - 1] = [...next]; return true; }
  // 앞뒤로 똑같은 머리글과 꼬리글만 뺀다. 표의 줄은 우연히 같아도 빼지 않는다.
  let top = 0, end = 0;
  while (top < window.length && top < next.length && bare(window[top]!) === bare(next[top]!)) top++;
  while (end < window.length - top && end < next.length - top && bare(window[window.length - 1 - end]!) === bare(next[next.length - 1 - end]!) && !next[next.length - 1 - end]!.text.includes(" | ")) end++;
  for (let i = top - 1; i >= 0; i--) if (/^(?:표 \(|#{1,6} )/.test(next[i]!.text)) { top = i; break; }
  // 카드가 이어지는 목록에서는 앞 쪽과 이 쪽의 첫 카드가 같은 별점으로, 끝 카드가 같은 단추로 이어질 수 있다. 몸에 되풀이되는 줄은 머리글이나 꼬리글이 아니다.
  const body = new Set([...window.slice(top, window.length - end), ...next.slice(top, next.length - end)].map(steady));
  while (top > 0 && body.has(steady(next[top - 1]!))) top--;
  while (end > 0 && body.has(steady(next[next.length - end]!))) end--;
  parts.push(next.slice(top, next.length - end));
  return false;
}
/** 한 화면씩 내리며 읽은 것을 잇는다. all 은 지금까지 모은 것이고 window(바로 앞 화면)로 끝난다. next 로 끝나는 새 묶음을 준다.
 * 같은 글이 되풀이되는 목록(별점, '담당 지정')에서는 앞뒤 화면의 처음과 끝이 우연히 같다. 그래서 같은 줄을 먼저 떼지 않고, 두 화면에서 가장 길게 이어 겹치는 곳을 찾는다. 겹친 것이 분명하지 않으면 두 번 준다: 줄이 빠지면 센 수가 틀린다. */
export function stitch(all: readonly PageLine[], window: readonly PageLine[], next: readonly PageLine[]): PageLine[] {
  const ids = new Map<string, number>(), id = (line: PageLine) => { const text = bare(line); let n = ids.get(text); if (n === undefined) ids.set(text, n = ids.size); return n; }, a = window.map(id), b = next.map(id);
  let head = 0, foot = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  if (head === a.length && head === b.length) return [...all];
  while (foot < a.length && foot < b.length && a[a.length - 1 - foot] === b[b.length - 1 - foot]) foot++;
  // 앞 화면의 줄이 모두 그대로 있고 사이에 줄이 붙었다('더 보기'를 누른 뒤).
  if (head + foot >= a.length) return [...all.slice(0, all.length - a.length + head), ...next.slice(head)];
  // 되풀이되는 줄 한둘만 같은 것은 겹친 것이 아니다.
  const many = new Set<number>(), once = new Set<number>(); for (const one of a) if (once.has(one)) many.add(one); else once.add(one);
  // 겹친 곳의 앞(이 화면의 머리글)과 뒤(앞 화면의 꼬리글)에는 바뀌는 줄이 조금 있을 수 있다('불러오는 중').
  let best = { from: 0, to: 0, n: 0 };
  const along = (down: number) => { for (let j = 0, n = 0; j + down <= a.length; j++) {
    if (j < b.length && j + down < a.length && a[j + down] === b[j]) { n++; continue; }
    const from = j + down - n, to = j - n, loose = Math.max(0, to - head) + Math.max(0, a.length - (from + n) - foot);
    if (n > best.n && loose <= LOOSE && (!loose || n >= LOOSE * 2) && (n > LOOSE || a.slice(from, from + n).some(one => !many.has(one)))) best = { from, to, n };
    n = 0;
  } };
  for (let down = 1; down < a.length; down++) along(down);
  // 내리지 않았는데 아래에 줄이 붙은 화면('더 보기'를 누른 뒤).
  if (!best.n) along(0);
  const { from, to, n } = best;
  if (!n) return [...all, ...next];
  const tail = a.length - (from + n), rest = next.slice(to + n), kept = Math.max(0, tail - foot), end = all.length - tail;
  // 머리글과 꼬리글이 함께 바뀌어 모은 것의 끝이 앞 화면과 어긋났으면 자르지 않고 붙인다.
  if (window.slice(a.length - tail).some((line, i) => bare(line) !== bare(all[end + i]!))) return [...all, ...next.slice(Math.min(head, to), to), ...rest];
  // 꼬리글은 새 화면의 것으로 바꾸고, 새 화면에 없는 줄은 둔다.
  return [...all.slice(0, end + kept), ...next.slice(Math.min(head, to), to), ...rest];
}
/** 방금 누른 단추의 줄을 뺀다. 카드마다 같은 이름의 단추가 있을 수 있으므로 맨 아래 것만, 그 줄에 다른 글이 없을 때만 뺀다. */
export function pressed(lines: readonly PageLine[], turn: Turn): PageLine[] {
  const at = lines.findLastIndex(line => turnAt([line], turn) !== null);
  return at >= 0 && /^\[e\d+\] [^[]*$/.test(lines[at]!.text) ? lines.filter((_, i) => i !== at) : [...lines];
}
/** 겹친 곳의 앞뒤에서 달라도 되는 줄 수. */
const LOOSE = 3;
/** 번호 하나의 둘레: 앞의 네 줄과 그 줄(near), 그 줄과 뒤의 네 줄(next). 내리면 다시 그려져 번호가 바뀌는 목록에서 같은 것을 다시 찾는 데 쓴다. 보이는 줄의 맨 위에 있던 것은 앞이, 맨 아래에 있던 것은 뒤가 달라지므로 둘 다 둔다. */
export interface Around { near: string; next: string }
export function around(lines: readonly PageLine[]): Map<string, Around> {
  const texts = lines.map(bare), out = new Map<string, Around>();
  lines.forEach((line, i) => { for (const [k, one] of labels([line]).entries()) { const self = `${k}\n${one.name}`; out.set(one.n, { near: [...texts.slice(Math.max(0, i - 4), i + 1), self].join("\n"), next: [...texts.slice(i, i + 5), self].join("\n") }); } });
  return out;
}
export interface Known { role: string; around?: Around }
/** 지금 화면(refs)에서 want 와 같은 것. 앞이나 뒤의 글이 같은 것이 하나뿐일 때만 준다. 앞서 본 것(old)에서도 하나뿐이었어야 한다. */
export function again(refs: ReadonlyMap<string, Known>, want: Known, old: Iterable<Known>): string | null {
  if (!want.around) return null;
  const before = [...old];
  for (const key of ["near", "next"] as const) {
    const same = (one: Known) => one.role === want.role && one.around?.[key] === want.around![key];
    if (before.filter(same).length > 1) continue;
    const found = [...refs].filter(([, one]) => same(one));
    if (found.length === 1) return found[0]![0];
  }
  return null;
}
/** 모은 것 하나로. 지난 쪽의 번호는 이제 누를 수 없으므로 뺀다. */
export const joined = (parts: readonly PageLine[][]): PageLine[] => parts.flatMap((part, i) => [...(parts.length > 1 ? [{ text: `(${i + 1}번째 화면)` }] : []), ...(i < parts.length - 1 ? part.map(line => ({ ...line, text: bare(line) })) : part)]);
