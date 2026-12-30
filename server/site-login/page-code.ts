// 0.4.0: 대화창에서 사이트 로그인 — 브라우저의 화면 안에서 도는 코드. String(함수) 로 보내므로 바깥의 이름을 쓰지 않는다.
//
// 칸에 든 값은 어떤 코드도 돌려주지 않는다: 무슨 칸이 있는지, 지금 주소가 무엇인지만 읽는다.
import type { SiteLoginViewOnly } from "../../shared/types.ts";

/** 프레임 하나의 요약. 값과 화면의 글은 없다. */
export interface FrameLook {
  origin: string;
  path: string;
  /** 문서가 만들어진 때. 새 화면인지 가른다. */
  doc: number;
  loaded: boolean;
  passwords: number;
  id: boolean;
  code: boolean;
  /** 한 자리씩 나뉜 번호 칸이면 칸 수. */
  codeBoxes: number;
  /** 비밀번호를 바꾸거나 새로 만드는 화면. */
  change: boolean;
  logout: boolean;
  captcha: boolean;
  keypad: boolean;
  /** 양식과 누를 단추가 보내는 곳이 https 인가(양식이 없으면 true). */
  action: boolean;
  /** 이 프레임의 크기(보이지 않는 프레임을 가른다). */
  area: number;
  /** 이 문서의 HTTP 상태. 브라우저가 알려 주지 않으면 0. */
  status?: number;
  /** 이 브라우저로는 로그인할 수 없다고 막는 글이 있고 로그인할 칸이 없다. */
  refused?: boolean;
}

/* eslint-disable */
/** 이 프레임에 무슨 칸이 있는가. mark 를 주면 그 칸에 표시를 단다(넣는 호출이 그 표시로 찾는다). */
export function lookFrame(mark?: string): FrameLook & { why?: string } {
  const doc = document, win = window as any;
  const seen = (el: any): boolean => {
    if (!el || el.disabled || el.readOnly && el.type !== "password" || !el.getClientRects().length) return false;
    const box = el.getBoundingClientRect(), style = win.getComputedStyle(el);
    return box.width >= 8 && box.height >= 8 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || 1) > 0.05 && box.right > 0 && box.bottom > -win.scrollY;
  };
  const labelOf = (el: any): string => [el.name, el.id, el.placeholder, el.title, el.getAttribute("aria-label"), el.autocomplete, ...Array.from(el.labels || []).map((l: any) => l.textContent)].filter(Boolean).join(" ").slice(0, 400);
  const every: any[] = [];
  const walk = (root: any, depth: number): void => {
    for (const el of root.querySelectorAll("input")) every.push(el);
    if (depth < 4) for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
  };
  walk(doc, 0);
  const inputs = every.filter(seen), typed = inputs.filter((el) => ["text", "email", "tel", "number", "", "search"].includes(el.type));
  const passwords = inputs.filter((el) => el.type === "password");
  const CODE = /one-time-code|otp|passcode|verif|auth.?(?:code|num|no\b)|sms.?code|인증\s*(?:번호|코드)|확인\s*코드|보안\s*코드|일회용/i;
  const NOT_ID = /search|검색|query|captcha|자동입력|보안문자/i;
  const boxes = typed.filter((el) => el.maxLength === 1);
  const codes = typed.filter((el) => CODE.test(labelOf(el)) && !NOT_ID.test(labelOf(el)));
  const code = codes[0] ?? (boxes.length >= 4 && boxes.length <= 8 ? boxes[0] : null);
  // 비밀번호 칸으로 된 인증번호 칸(가려서 받는 곳): 이름이 번호이고 비밀번호라는 말이 없을 때만.
  const hiddenCode = !code && passwords.length === 1 && CODE.test(labelOf(passwords[0])) && !/비밀번호|password|passwd|\bpw\b/i.test(labelOf(passwords[0])) ? passwords[0] : null;
  const secrets = hiddenCode ? [] : passwords;
  const form = secrets[0]?.form ?? null;
  // 아이디 칸: 비밀번호 칸과 같은 양식에서 그 앞에 있는 마지막 글자 칸. 비밀번호 칸이 없으면 아이디라고 적힌 칸.
  const ID = /user|login|log.?id|\bid\b|uid|mb_?id|email|e-?mail|account|아이디|이메일|계정|휴대폰|전화/i;
  const before = secrets.length ? typed.filter((el) => el !== code && !NOT_ID.test(labelOf(el)) && el.form === form && (el.compareDocumentPosition(secrets[0]) & 4)) : [];
  const id = before.filter((el) => ID.test(labelOf(el))).at(-1) ?? before.at(-1) ?? (secrets.length || code || hiddenCode ? null : typed.find((el) => !NOT_ID.test(labelOf(el)) && /username|email|아이디|이메일|log.?in|user.?id/i.test(labelOf(el)))) ?? null;
  const short = (el: any): string => String(el.innerText || el.value && el.tagName === "INPUT" && /^(?:submit|button|image)$/.test(el.type) && el.value || el.alt || el.getAttribute("aria-label") || el.title || "").replace(/\s+/g, " ").trim().slice(0, 40);
  const presses = Array.from(doc.querySelectorAll("button, a, input[type=submit], input[type=button], input[type=image], [role=button]")).filter((el: any) => el.getClientRects().length) as any[];
  const logout = presses.some((el) => /^(?:로그\s*아웃|log\s*out|sign\s*out|logout|signout)$/i.test(short(el)) || el.tagName === "A" && /(?:^|[/_-])(?:logout|signout|log-out|sign-out)(?:$|[/?._-])/i.test(el.getAttribute("href") || ""));
  // 본문은 보지 않는다: 보통 로그인 화면에도 '비밀번호 재설정' 고리가 있다. 제목과 칸의 이름만 본다.
  const heads = Array.from(doc.querySelectorAll("h1, h2, h3, legend")).filter((el: any) => el.getClientRects().length).map((el: any) => el.textContent).join(" ").slice(0, 2_000);
  const change = secrets.length > 1 || secrets.some((el) => el.autocomplete === "new-password" || /새\s*비밀번호|new.?pass/i.test(labelOf(el))) || secrets.length > 0 && /새\s*비밀번호|비밀번호\s*(?:변경|재설정)|(?:change|new|update) (?:your )?password/i.test(heads);
  const pictures = Array.from(doc.querySelectorAll("iframe, img, canvas")).filter((el: any) => {
    // 숨겨 둔 그림 문자 창은 화면 밖에 있거나 visibility 가 hidden 이다.
    const box = el.getBoundingClientRect();
    return box.width > 40 && box.height > 20 && box.top > -2_000 && win.getComputedStyle(el).visibility !== "hidden";
  }) as any[];
  const captcha = pictures.some((el) => /recaptcha\/(?:api2|enterprise)\/bframe|hcaptcha|turnstile|captcha/i.test(`${el.src || ""} ${el.id} ${el.className?.baseVal ?? el.className} ${el.alt || ""}`) && !/recaptcha\/(?:api2|enterprise)\/anchor.*size=invisible/i.test(el.src || ""))
    || inputs.some((el) => /captcha|자동입력|보안문자/i.test(labelOf(el)));
  // 키보드 보안·보안 키패드 프로그램의 이름. 이런 곳은 넣은 값을 빈 것으로 볼 수 있다.
  const keypad = Array.from(doc.scripts).some((el) => /nppfs|nprotect|npkc|npefds|touchen|raonk|raonsecure|transkey|ksign|keysharp|kings.?online|kdefense|astx|safetykey|yettiesoft|vestcert|nfilter|mtk\b|e2e.?keypad/i.test(el.src || el.id || ""))
    || secrets.some((el) => /nppfs|transkey|tk_|nfilter|keypad/i.test(`${el.className} ${el.id}`) || el.readOnly);
  // 누를 단추.
  const field = secrets[0] ?? code ?? hiddenCode ?? id;
  let go: any = null;
  if (field) {
    const near = field.form ?? field.closest?.("form, [role=form], fieldset, section, main, div") ?? doc;
    const inside = (el: any): boolean => near.contains(el) || !!field?.form && el.form === field.form;
    // 소셜 로그인 단추('… 로 로그인')를 누르지 않게 글이 꼭 맞는 것만 고른다.
    const GO = /^(?:로그인(?:\s*하기)?|로그온|log\s?in|sign\s?in|log\s?on|다음|계속|확인|인증(?:하기)?|제출|next|continue|submit|verify|confirm|login)$/i;
    go = presses.find((el) => inside(el) && !el.disabled && GO.test(short(el)));
    // 칸을 감싼 상자가 단추까지 닿지 않으면 화면 전체에서 글이 꼭 맞는 단추 하나를 찾는다.
    if (!go) { const all = presses.filter((el) => !el.disabled && GO.test(short(el)) && el.tagName !== "A"); if (all.length === 1) go = all[0]; }
    if (!go && field.form) { const sends = presses.filter((el) => el.form === field.form && (el.type === "submit" || el.type === "image") && !el.disabled); if (sends.length === 1) go = sends[0]; }
  }
  // 단추의 formaction 이 양식의 action 보다 앞선다. 엔터를 누르면 양식의 첫 보내기 단추가 눌린 것과 같다.
  let action = true;
  const sends = field?.form ? [field.form.getAttribute("action"), go?.form && go.form !== field.form ? go.form.getAttribute("action") : null, (go ?? Array.from(field.form.elements).find((el: any) => el.type === "submit") as any)?.getAttribute("formaction")] : [];
  for (const to of sends) if (to) try { const at = new URL(to, location.href); if (!/^(?:https|javascript):$/.test(at.protocol) && at.origin !== location.origin) action = false; } catch { action = false; }
  // 사이트가 이 브라우저의 로그인을 막는 화면. 칸이 없고 글이 짧으며, 브라우저 탓이라는 말과 함께 로그인을 막는다는 말이나 거절 주소가 있을 때만이다. 글은 돌려주지 않는다.
  let refused = false;
  if (!field && !inputs.length) {
    const text = String(doc.body?.innerText || "").trim();
    refused = text.length <= 1_500
      && /브라우저[^.\n]{0,40}(?:안전하지\s*않|지원(?:되지|하지)\s*않|허용(?:되지|하지)\s*않)|(?:지원(?:되지|하지)\s*않는|허용(?:되지|하지)\s*않는|안전하지\s*않은|자동화된?)\s*브라우저|browsers?\b[^.\n]{0,60}\bnot (?:be )?(?:secure|supported|allowed)|(?:unsupported|automated|insecure) browser/i.test(text)
      && (/로그인할 수 없|로그인[을를이]?\s*(?:차단|거부|거절|제한)|couldn.t sign you in|(?:can.?t|cannot|unable to) sign (?:you )?in|sign.?in (?:was |is |has been )?(?:blocked|rejected|denied|refused)/i.test(text)
        || /(?:^|[/_.-])(?:reject(?:ed)?|denied|blocked|disallowed|unsupported(?:[_-]?browser)?)(?=$|[/_.-])/i.test(location.pathname));
  }
  if (mark) {
    for (const el of Array.from(doc.querySelectorAll("[data-iamceo]"))) el.removeAttribute("data-iamceo");
    const put = (el: any, name: string) => el?.setAttribute("data-iamceo", `${name}-${mark}`);
    put(id, "id"); put(secrets[0], "pw"); put(code ?? hiddenCode, "code"); put(go, "go");
  }
  return { origin: location.origin, path: location.pathname, doc: performance.timeOrigin, loaded: doc.readyState === "complete", passwords: secrets.length, id: !!id, code: !!(code ?? hiddenCode), codeBoxes: codes.length ? 0 : code ? boxes.length : 0,
    change, logout, captcha, keypad, action, area: win.innerWidth * win.innerHeight, status: (performance.getEntriesByType("navigation")[0] as any)?.responseStatus || 0, refused };
}

/** 표시를 단 칸이 이 프레임에 있고 넣어도 되는가. ok 가 아니면 넣지 않는다. name 이 focus 면 초점이 있는 칸이다. */
export function checkField(name: string, origin: string, onlyPassword: boolean, allowLocal: boolean): "none" | "ok" | "moved" | "insecure" | "not_password" | "many" {
  const find = (root: any, what: string): any => {
    const here = root.querySelector(`[data-iamceo="${what}"]`);
    if (here) return here;
    for (const host of root.querySelectorAll("*")) { const inner = host.shadowRoot && find(host.shadowRoot, what); if (inner) return inner; }
    return null;
  };
  const el = find(document, name);
  if (!el) return "none";
  if (location.origin !== origin) return "moved";
  if (location.protocol !== "https:" && !(allowLocal && /^127\.0\.0\.1$|\.iamceo\.test$/.test(location.hostname))) return "insecure";
  if (el.form) {
    const go = find(document, `go-${name.slice(name.indexOf("-") + 1)}`), first = Array.from(el.form.elements).find((e: any) => e.type === "submit") as any;
    for (const to of [el.form.getAttribute("action"), go?.form && go.form !== el.form ? go.form.getAttribute("action") : null, (go ?? first)?.getAttribute("formaction")]) if (to) try { const at = new URL(to, location.href); if (!/^(?:https|javascript):$/.test(at.protocol) && at.origin !== location.origin) return "insecure"; } catch { return "insecure"; }
  }
  if (onlyPassword && el.type !== "password") return "not_password";
  if (name.startsWith("pw-") && Array.from(document.querySelectorAll("input[type=password]")).filter((e: any) => e.getClientRects().length && e.getBoundingClientRect().width >= 8 && !e.disabled).length > 1) return "many";
  return "ok";
}

/** 넣은 비밀 칸을 비운다. */
export function clearSecrets(): void {
  for (const el of Array.from(document.querySelectorAll("input[type=password], [data-iamceo^='code-'], [data-iamceo^='pw-']")) as any[]) if (el.value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

/** 초점이 있는 칸. 프레임이 초점이면 frame, 글자 칸이 아니면 null. mark 를 주면 표시를 단다. */
export function focusOf(mark?: string): { kind: "frame" } | { kind: "field"; origin: string; password: boolean } | null {
  let el = document.activeElement as any;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body) return null;
  if (el.tagName === "IFRAME" || el.tagName === "FRAME") return { kind: "frame" };
  const field = el.tagName === "TEXTAREA" || el.isContentEditable || el.tagName === "INPUT" && !["button", "submit", "checkbox", "radio", "file", "image", "reset", "range", "color", "hidden"].includes(el.type);
  if (!field) return null;
  if (mark) { for (const old of Array.from(document.querySelectorAll("[data-iamceo]"))) old.removeAttribute("data-iamceo"); el.setAttribute("data-iamceo", `focus-${mark}`); }
  return { kind: "field", origin: location.origin, password: el.type === "password" };
}

/**
 * 사이트가 되묻는 창(confirm)을 대신 받는다: 글을 적어 두고 정해 둔 답(처음은 '취소')을 준다. Aside 에서만 쓴다. 그냥 두면 Aside 가 묻지 않고 '확인'으로 답한다.
 * 맨 바깥 화면에서만 된다: 프레임의 evaluate 는 사이트와 떨어진 세계에서 돌아 confirm 을 바꾸지 못한다(다른 함수들은 화면만 읽으므로 상관없다).
 */
export function holdDialogs(): void {
  const win = window as any;
  if (win.__iamceoAsk) return;
  const ask = win.__iamceoAsk = { text: null as string | null, next: false };
  win.confirm = (message: unknown) => { const answer = ask.next; ask.next = false; ask.text = answer ? null : String(message ?? "").slice(0, 300); return answer; };
}
export function takeDialog(next: boolean | null): string | null {
  const ask = (window as any).__iamceoAsk;
  if (!ask) return null;
  if (next !== null) { ask.next = next; ask.text = null; }
  return ask.text;
}
/** 표시를 단 요소(그림자 안까지). 누를 단추를 찾을 때 쓴다. */
export function markedField(name: string): unknown {
  const find = (root: any): any => {
    const here = root.querySelector(`[data-iamceo="${name}"]`);
    if (here) return here;
    for (const host of root.querySelectorAll("*")) { const inner = host.shadowRoot && find(host.shadowRoot); if (inner) return inner; }
    return null;
  };
  return find(document);
}
/** 표시를 단 칸에 초점을 준다. all 이면 있던 글을 골라 새 글로 바뀌게 한다. 초점이 그 칸에 갔으면 지금 든 글자 수, 아니면 -1. */
export function readyField(name: string, all: boolean): number {
  const find = (root: any): any => {
    const here = root.querySelector(`[data-iamceo="${name}"]`);
    if (here) return here;
    for (const host of root.querySelectorAll("*")) { const inner = host.shadowRoot && find(host.shadowRoot); if (inner) return inner; }
    return null;
  };
  const el = find(document);
  if (!el) return -1;
  const now = (): any => { let at = document.activeElement as any; while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement; return at; };
  if (now() !== el) el.focus();
  if (all) try { el.select?.(); } catch { /* 고를 수 없는 칸 */ }
  return now() === el ? (el.value ?? el.textContent ?? "").length : -1;
}
/**
 * 표시를 단 칸(name)에 초점을 주고 바로 글을 넣는다. 칸이 든 문서 안에서 한 번에 돌므로 그사이 다른 사이트의 틀이 초점을 뺏어도 글은 이 칸에만 들어간다.
 * execCommand 는 input 만 알린다. 브라우저가 칠 때 먼저 알리는 beforeinput·textInput 은 여기서 보낸다(isTrusted 는 거짓이다): 그 사건을 받아 제 손으로 칸을 채우는 화면이 있다.
 * name 이 null 이면 한 자리씩 나뉜 칸의 둘째 글자부터다: 사이트가 옮긴 칸에 이어 넣는다. 앞 글자를 넣은 문서(doc)와 origin 이 그대로일 때만 넣는다.
 * put 은 그 칸에 정말 들어갔는가(사이트가 제 손으로 채운다고 한 것은 부른 쪽이 다시 본다).
 */
export function typeField(value: string, origin: string, name: string | null, doc: number): { doc: number; put: boolean } | "none" | "moved" | "failed" {
  const world = globalThis as any, here = performance.timeOrigin;
  if (location.origin !== origin || name === null && here !== doc) return "moved";
  const find = (root: any): any => {
    const at = root.querySelector(`[data-iamceo="${name}"]`);
    if (at) return at;
    for (const host of root.querySelectorAll("*")) { const inner = host.shadowRoot && find(host.shadowRoot); if (inner) return inner; }
    return null;
  };
  const now = (): any => { let at = document.activeElement as any; while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement; return at; };
  const frame = (el: any): boolean => /^I?FRAME$/.test(el?.tagName), size = (el: any): number => (el?.value ?? el?.textContent ?? "").length;
  let el: any;
  if (name !== null) {
    el = find(document);
    if (!el) return "none";
    if (now() !== el) el.focus();
    if (!name.startsWith("focus-")) try { el.select?.(); } catch { /* 고를 수 없는 칸 */ }
    if (now() !== el) return "failed";
    // 다른 틀이 초점을 가져가면 사이트가 어느 칸으로 옮겨 두었는지 알 수 없게 된다. 이 문서의 칸에 초점이 올 때마다 적어 둔다.
    if (!world.__iamceoAt) document.addEventListener("focusin", (event: any) => { const to = event.composedPath()[0]; if (to && !frame(to)) world.__iamceoAt = to; }, true);
    world.__iamceoAt = el;
  } else {
    if (frame(now())) world.__iamceoAt?.focus();
    el = now();
    if (frame(el)) return "failed";
  }
  const before = size(el);
  const tell = (event: any): boolean => el.dispatchEvent(event), old = document.createEvent("TextEvent") as any;
  old.initTextEvent("textInput", true, true, window, value);
  if (!tell(new InputEvent("beforeinput", { inputType: "insertText", data: value, bubbles: true, cancelable: true, composed: true })) || !tell(old)) return { doc: here, put: true };
  // 그 사건을 받은 사이트가 초점을 옮겼으면 넣지 않는다.
  if (now() !== el) return "failed";
  document.execCommand("insertText", false, value);
  return { doc: here, put: (size(el) > 0 || !!el?.validity?.badInput) && (now() === el || size(el) !== before) };
}
/** 표시를 단 칸에 든 글자 수(값은 돌려주지 않는다)와 아직 초점이 있는지. */
export function filledField(name: string): { length: number; focused: boolean } {
  let at = document.activeElement as any;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  const find = (root: any): any => {
    const here = root.querySelector(`[data-iamceo="${name}"]`);
    if (here) return here;
    for (const host of root.querySelectorAll("*")) { const inner = host.shadowRoot && find(host.shadowRoot); if (inner) return inner; }
    return null;
  };
  const el = find(document);
  return { length: el ? (el.value ?? el.textContent ?? "").length : 0, focused: !!el && el === at };
}
/* eslint-enable */

/** 여러 프레임을 합친 화면 하나. */
export interface PageLook {
  /** 맨 바깥 화면의 주소. */
  top: { origin: string; path: string };
  /** 칸이 든 프레임(없으면 맨 바깥 화면). 카드의 주소는 이것이다. */
  origin: string;
  path: string;
  doc: number;
  loaded: boolean;
  passwords: number; id: boolean; code: boolean; codeBoxes: number;
  change: boolean; logout: boolean; captcha: boolean; keypad: boolean; action: boolean;
  /** 맨 바깥 화면의 HTTP 상태. 모르면 없다. */
  status?: number;
  /** 맨 바깥 화면이 이 브라우저의 로그인을 막는다고 하고, 어느 프레임에도 대표가 할 것(칸·그림 문자)이 없다. */
  refused?: true;
}

/** 칸이 든 프레임을 고른다: 비밀번호 칸, 번호 칸, 아이디 칸 차례. 아주 작은 프레임(추적용)은 보지 않는다. */
export function mergeLooks(frames: readonly (FrameLook | null)[]): PageLook | null {
  const top = frames[0];
  if (!top) return null;
  const list = frames.filter((f): f is FrameLook => !!f && (f === top || f.area >= 10_000));
  const main = list.find(f => f.passwords > 0) ?? list.find(f => f.code) ?? list.find(f => f.id) ?? top;
  return { top: { origin: top.origin, path: top.path }, origin: main.origin, path: main.path, doc: main.doc, loaded: list.every(f => f.loaded), passwords: main.passwords, id: main.id, code: main.code, codeBoxes: main.codeBoxes,
    change: main.change, logout: list.some(f => f.logout), captcha: list.some(f => f.captcha), keypad: list.some(f => f.keypad), action: main.action, ...(top.status ? { status: top.status } : {}),
    ...(top.refused && !main.passwords && !main.id && !main.code && !list.some(f => f.captcha || f.logout) ? { refused: true as const } : {}) };
}

/** 로그인할 것이 없는 오류 화면(4xx·5xx)이면 그 상태, 아니면 0. 401·403 으로 로그인 칸을 주는 사이트가 있어 칸을 함께 본다. 그림 문자는 대표가 화면을 보며 풀 수 있어 오류로 치지 않는다. 브라우저를 막는 화면(refused)은 주소 탓이 아니라 따로 다룬다. */
export const errorStatus = (look: PageLook): number => !look.refused && (look.status ?? 0) >= 400 && !look.passwords && !look.id && !look.code && !look.captcha ? look.status! : 0;

/** 칸을 그리지 않고 화면 보기로 가야 하는 까닭. */
export function viewOnlyOf(look: PageLook): SiteLoginViewOnly | undefined {
  if (look.passwords > 1 || look.change && look.passwords) return "many_passwords";
  if (!look.passwords && !look.id) return "no_form";
  if (!look.action) return "insecure";
  return look.keypad ? "keypad" : look.captcha ? "captcha" : undefined;
}
