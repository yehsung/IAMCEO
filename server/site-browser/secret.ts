// 0.5.0: AI 팀에게 값을 보이지도 쓰게 하지도 않는 칸(비밀번호, 인증번호, 카드). 여기서만 정한다.

/** password 는 로그인 화면이라는 표시로도 쓴다. */
export type SecretKind = "password" | "code" | "card" | "secret";
const PASSWORD = /비밀\s*번호|패스워드|암호(?!화)|password|passwd|passphrase|(?:^|[^a-z])(?:pw|pwd|pin)(?:$|[^a-z])/i, CODE = /one-time-code|(?:^|[^a-z])(?:otp|totp|2fa|mfa)(?:$|[^a-z])|인증\s*(?:번호|코드)|일회용\s*(?:번호|비밀)|보안\s*코드/i, CARD = /카드\s*번호|(?:^|[^a-z])(?:cvc|cvv|csc|card.?number)(?:$|[^a-z])|유효\s*기간/i;

/** 칸의 속성([이름, 값, …])과 이름표로 가른다. 비밀 칸이 아니면 null. */
export function secretKind(attributes: readonly string[], label = ""): SecretKind | null {
  const at = new Map<string, string>();
  for (let i = 0; i + 1 < attributes.length; i += 2) at.set(attributes[i]!.toLowerCase(), attributes[i + 1]!);
  const type = (at.get("type") ?? "").toLowerCase(), auto = (at.get("autocomplete") ?? "").toLowerCase();
  if (type === "password" || /(?:current|new)-password/.test(auto)) return "password";
  if (/one-time-code/.test(auto)) return "code";
  if (/(?:^|\s)cc-/.test(auto)) return "card";
  if (["hidden", "checkbox", "radio", "submit", "button", "search", "date"].includes(type)) return null;
  const said = [at.get("name"), at.get("id"), at.get("placeholder"), at.get("aria-label"), at.get("title"), label].filter(Boolean).join(" ").slice(0, 400);
  return PASSWORD.test(said) ? "password" : CODE.test(said) ? "code" : CARD.test(said) ? "card" : null;
}

/* eslint-disable */
/** 화면 안에서 돈다(사이트와 떨어진 세계). 글을 쓰는 칸 모두의 속성과 이름표를 준다(값은 주지 않는다). sure 는 속성만으로는 모르는 비밀 칸이다: 비밀번호 칸이었다가 글자 칸으로 바뀐 것, 글자를 점으로 가린 것. */
export function listFields(): { attrs: string[]; label: string; sure: boolean }[] {
  const world = globalThis as any, once: WeakSet<Element> = (world.__iamceoOnce ??= new WeakSet()), all: any[] = [];
  const watch = (root: any) => {
    if (once.has(root)) return;
    once.add(root);
    new MutationObserver((list) => { for (const m of list) { if (String(m.oldValue).toLowerCase() === "password") once.add(m.target as Element); } }).observe(root, { subtree: true, attributes: true, attributeFilter: ["type"], attributeOldValue: true });
  };
  const walk = (root: any, depth: number) => {
    watch(root);
    for (const el of root.querySelectorAll("input, textarea, [contenteditable]")) if (!/^(?:hidden|checkbox|radio|submit|button|image|reset|file|range|color)$/.test(el.type)) all.push(el);
    if (depth < 6) for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
  };
  walk(document, 0);
  world.__iamceoFields = all;
  return all.map((el) => {
    if (el.type === "password") once.add(el);
    const veil = (getComputedStyle(el) as any).webkitTextSecurity, attrs = ["type", "name", "id", "autocomplete", "placeholder", "aria-label", "title"].flatMap((name) => el.hasAttribute(name) ? [name, String(el.getAttribute(name)).slice(0, 200)] : []);
    return { attrs, label: Array.from(el.labels || []).map((l: any) => l.textContent).join(" ").slice(0, 200), sure: once.has(el) || !!veil && veil !== "none" };
  });
}
/** 앞의 listFields 가 센 차례로 칸을 고른다. */
export function pickFields(at: number[]): Element[] { const all = (globalThis as any).__iamceoFields || []; return at.map((i) => all[i]).filter(Boolean); }
/** 그림을 찍는 동안 비밀 칸의 글을 가렸다가 되돌린다. */
export function veilFields(at: number[], on: boolean): void {
  const world = globalThis as any;
  if (!on) { for (const [el, was] of world.__iamceoVeil || []) { if (was === null) el.removeAttribute("style"); else el.setAttribute("style", was); } world.__iamceoVeil = []; return; }
  world.__iamceoVeil = at.map((i) => (world.__iamceoFields || [])[i]).filter(Boolean).map((el: any) => { const was = el.getAttribute("style"); el.style.setProperty("-webkit-text-fill-color", "transparent", "important"); return [el, was]; });
}
/* eslint-enable */
/** listFields 의 답에서 비밀 칸만: [몇째, 갈래]. */
export const secretFields = (fields: readonly { attrs: string[]; label: string; sure: boolean }[]): [number, SecretKind][] => fields.flatMap(({ attrs, label, sure }, i): [number, SecretKind][] => { const kind = secretKind(attrs, label) ?? (sure ? "secret" : null); return kind ? [[i, kind]] : []; });
