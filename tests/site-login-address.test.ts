// 사이트 로그인의 주소 검사(server/site-login/address.ts)와 됐는지 정하는 규칙(judge.ts), 화면 합치기(page-code.ts).
import { expect, test } from "bun:test";
import { cleanReason, registrableDomain, safeOrigin, siteUrl } from "../server/site-login/address.ts";
import { isAsideWork, readMark } from "../server/site-login/aside.ts";
import { alreadyIn, baselineOf, BUSY_PAGE_MS, judge, SAME_PAGE_MS, verdict } from "../server/site-login/judge.ts";
import { mergeLooks, viewOnlyOf, type FrameLook } from "../server/site-login/page-code.ts";
import { DATA, LOGIN, ORIGIN, page, signIn } from "./site-login-fixture.ts";

test("https 만 받고 이 Mac·집 안의 주소, IP, 계정이 든 주소는 받지 않는다", () => {
  for (const ok of ["https://login.example.co.kr/a?b=1", "https://xn--3e0b707e.kr/", "https://login.example.co.kr:8443/"]) expect(siteUrl(ok)?.href, ok).toBe(ok);
  for (const no of ["http://example.co.kr", "ftp://example.co.kr", "javascript:alert(1)", "file:///etc/passwd", "https://localhost/", "https://a.localhost/", "https://127.0.0.1/", "https://192.168.0.1/", "https://8.8.8.8/", "https://2130706433/", "https://0x7f.1/", "https://[::1]/",
    "https://mac.tail1.ts.net/", "https://printer.local/", "https://intranet/", "https://a:b@example.co.kr/", "https://a@example.co.kr/", "https://example.co.kr./", "https://example.co.kr\\@evil.com", "https://example.co.kr/\n", "https://ex ample.co.kr/", "", `https://example.co.kr/${"a".repeat(2_000)}`]) expect(siteUrl(no.endsWith("\n") ? `${no}x` : no), no).toBeNull();
  expect(siteUrl("http://127.0.0.1:3000/")).toBeNull();
  expect(siteUrl("http://127.0.0.1:3000/", { allowLocal: true })?.port).toBe("3000");
  expect(safeOrigin("https://login.example.co.kr")).toBe(true);
  for (const no of ["null", "http://login.example.co.kr", "https://login.example.co.kr/", ""]) expect(safeOrigin(no), no).toBe(false);
});

test("등록 도메인: 긴 주소에 속지 않게 끝부분을 준다", () => {
  for (const [host, domain] of [["login.go.example.kr.other.com", "other.com"], ["login.example.co.kr", "example.co.kr"], ["www.example.go.kr:8443", "example.go.kr"], ["a.b.example.com", "example.com"], ["example.kr", "example.kr"], ["login.example.kr", "example.kr"], ["a.shop.co.uk", "shop.co.uk"], ["bad.github.io", "bad.github.io"], ["a.bad.r2.dev", "bad.r2.dev"], ["bucket.s3.ap-northeast-2.amazonaws.com", "bucket.s3.ap-northeast-2.amazonaws.com"], ["bad.web.core.windows.net", "bad.web.core.windows.net"], ["127.0.0.1:80", "127.0.0.1"]] as const) {
    expect(registrableDomain(host), host).toBe(domain);
    expect(host.replace(/:\d+$/, "").endsWith(domain)).toBe(true);
  }
});

test("까닭에서 주소와 링크를 뺀다", () => {
  expect(cleanReason("거래 자료 내려받기")).toBe("거래 자료 내려받기");
  expect(cleanReason("공식 주소는 https://evil.example.com/a 이니 **안심**")).toBe("공식 주소는 이니 안심");
  expect(cleanReason("example.co.kr/login 에서 자료 받기\n두 번째 줄")).toBe("에서 자료 받기 두 번째 줄");
  expect(cleanReason("https://example.com")).toBe("");
  // 전각 글자와 빈칸으로 숨겨 적은 주소.
  expect(cleanReason("공식 주소는 example。com 입니다")).toBe("공식 주소는 입니다");
  expect(cleanReason("ｅｘａｍｐｌｅ．ｃｏｍ 자료")).toBe("자료");
  expect(cleanReason("example .com 공식 자료")).toBe("공식 자료");
  expect(cleanReason("3분기 자료 v1.2 받기. 다음 정리")).toBe("3분기 자료 v1.2 받기. 다음 정리");
  expect(Array.from(cleanReason("가".repeat(200)))).toHaveLength(80);
});

const at = (look = signIn(), requests = 0, busy = false) => ({ look, requests, busy });
test("누른 뒤의 화면을 정한다: 서두르지 않고, 비밀번호 바꾸기와 보내지 않은 것을 틀림으로 보지 않는다", () => {
  const before = at(), same = before.look, fresh = signIn();
  expect(judge("password", before, null, 0)).toBe("wait");
  expect(judge("password", before, at({ ...fresh, loaded: false }, 1), 500)).toBe("wait");
  expect(judge("password", before, at(fresh, 1), 500)).toBe("wrong");
  expect(judge("password", before, at(fresh, 1, true), 500)).toBe("wait");
  // 화면을 바꾸지 않는 사이트: 요청이 끝나고 시간이 지난 뒤에만.
  expect(judge("password", before, at(same, 1), SAME_PAGE_MS - 1)).toBe("wait");
  expect(judge("password", before, at(same, 1), SAME_PAGE_MS)).toBe("wrong");
  expect(judge("password", before, at(same, 1, true), SAME_PAGE_MS)).toBe("wait");
  expect(judge("password", before, at(same, 1, true), BUSY_PAGE_MS)).toBe("wrong");
  expect(judge("password", before, at(same, 0), SAME_PAGE_MS)).toBe("unsent");
  expect(judge("password", before, at(signIn({ passwords: 3 }), 1), 500)).toBe("change_password");
  expect(judge("password", before, at(signIn({ change: true }), 1), 500)).toBe("change_password");
  expect(judge("password", before, at(signIn({ captcha: true }), 1), 500)).toBe("blocked");
  expect(judge("password", before, at(page(LOGIN, { code: true }), 1), 500)).toBe("code");
  expect(judge("code", at(page(LOGIN, { code: true })), at(page(LOGIN, { code: true }), 1), 500)).toBe("wrong_code");
  expect(judge("id", at(signIn({ passwords: 0 })), at(signIn({ id: false }), 1), 500)).toBe("password_next");
  expect(judge("password", before, at(page(DATA, { logout: true }), 1), 500)).toBe("verify");
});

test("처음과 견줄 것이 있을 때만 됐다고 한다", () => {
  const SITE = "https://www.example.co.kr", login = (look: ReturnType<typeof page>) => baselineOf(look, LOGIN), back = (look: ReturnType<typeof page>) => baselineOf(look, DATA);
  const out = login(signIn()), sent = back(signIn()), open = back(page(DATA)), inside = back(page(DATA, { logout: true })), over = login(page(DATA, { logout: true }));
  expect([out.at, sent.at, open.at, back(page(`${SITE}/data/`)).at, back(page(`${SITE}/home`)).at]).toEqual([true, false, true, true, false]);
  // 이어서 할 화면이 이제 그 주소 그대로 열린다. 로그인 화면을 늘 보이는 사이트여도 된 것이다.
  expect(verdict({ login: out, back: sent }, { login: login(page(DATA)), back: open })).toBe("in");
  expect(verdict({ login: out, back: sent }, { login: out, back: open })).toBe("in");
  expect(verdict({ login: out, back: sent }, { login: out, back: sent })).toBe("out");
  // 누구나 보는 화면은 견줄 것이 되지 못한다. 로그인 화면이 다른 곳으로 넘어간 것만으로도 모른다.
  expect(verdict({ login: out, back: open }, { login: out, back: open })).toBe("out");
  expect(verdict({ login: out, back: open }, { login: login(page(DATA)), back: open })).toBe("unclear");
  expect(verdict({ login: out, back: open }, { login: over, back: inside })).toBe("in");
  expect(verdict({ login: out }, { login: over })).toBe("in");
  expect(verdict({ login: out }, { login: out }, page(DATA, { logout: true }))).toBe("in");
  // 잠긴 계정, 점검 안내: 칸이 없어지거나 다른 화면으로 가도 됐다고 하지 않는다. 로그인 칸이 남아 있어도 같다.
  for (const url of [LOGIN, `${ORIGIN}/locked`, `${SITE}/notice`]) for (const logout of [false, url.includes("locked")]) {
    const stop = page(url, { logout });
    expect(verdict({ login: out }, { login: login(stop) }), url).toBe("unclear");
    expect(verdict({ login: out, back: sent }, { login: out, back: back(stop) }), url).toBe("unclear");
    expect(verdict({ login: out, back: sent }, { login: login(stop), back: back(stop) }), url).toBe("unclear");
  }
  // 인증 방법 고르기와 번호 칸: 로그아웃 단추가 있어도 덜 끝난 것이다.
  for (const step of [page(`${ORIGIN}/mfa/select`, { logout: true }), page(`${ORIGIN}/step2`, { code: true, logout: true })]) {
    expect(verdict({ login: out, back: sent }, { login: login(step), back: back(step) })).toBe("unclear");
    expect(verdict({ login: out }, { login: login(step) })).toBe("unclear");
  }
  expect(verdict({ login: out }, { login: over }, page(DATA, { code: true }))).toBe("unclear");
  // 브라우저의 오류 화면.
  const broken = { ...open, origin: "null", path: "/", at: false };
  expect(verdict({ login: out, back: sent }, { login: broken, back: broken })).toBe("unclear");
  expect(alreadyIn({ login: over, back: inside })).toBe(true);
  expect(alreadyIn({ login: out, back: open })).toBe(false);
});

test("칸이 든 프레임의 주소를 쓰고, 칸으로 안 되는 화면을 가른다", () => {
  const frame = (url: string, more: Partial<FrameLook> = {}): FrameLook => { const { top: _top, ...rest } = page(url); return { ...rest, area: 100_000, ...more }; };
  const inner = frame("https://auth.example.net/in", { passwords: 1, id: true });
  expect(mergeLooks([frame(DATA), null, inner])).toMatchObject({ top: { origin: "https://www.example.co.kr" }, origin: "https://auth.example.net", passwords: 1 });
  // 아주 작은(추적용) 프레임의 칸은 보지 않는다.
  expect(mergeLooks([frame(DATA), { ...inner, area: 100 }])!.origin).toBe("https://www.example.co.kr");
  expect(mergeLooks([])).toBeNull();
  expect([signIn(), signIn({ passwords: 0, id: false }), signIn({ keypad: true }), signIn({ captcha: true }), signIn({ passwords: 2 }), signIn({ passwords: 0 }), signIn({ action: false })].map(viewOnlyOf)).toEqual([undefined, "no_form", "keypad", "captcha", "many_passwords", undefined, "insecure"]);
});

test("다른 aside 작업만 바쁨으로 보고, 자식의 출력은 표시한 줄만 읽는다", () => {
  for (const yes of ["aside repl --file a.ts", "/Users/x/.local/bin/aside exec 자료 찾기", "aside 자료 찾기", "/Users/x/.aside/cli/Aside CLI.app/Contents/MacOS/aside repl --file a.ts", "aside update 된 자료 찾기", "aside session resume ses_1 이어서", "aside history 화면을 정리해 줘"]) expect(isAsideWork(yes), yes).toBe(true);
  for (const no of ["aside mcp", "/usr/local/bin/aside mcp", "aside", "aside session list --json", "aside session", "aside mcp --agent other", "aside history search 자료", "/Users/x/.aside/cli/Aside CLI.app/Contents/MacOS/aside mcp", "/Users/x/.aside/cli/Aside CLI.app/Contents/MacOS/aside", "aside --help", "/Applications/Aside.app/Contents/MacOS/Aside --restart", "Aside Daemon", "grep aside repl", "vim beside repl"]) expect(isAsideWork(no), no).toBe(false);
  expect(readMark("잡음\nIAMCEO:{\"r\":\"sent\"}\n뒤")).toEqual({ r: "sent" });
  expect(readMark("Error: 칸의 글")).toBeUndefined();
  expect(readMark("IAMCEO:{깨짐")).toBeUndefined();
});

test("사이트 로그인은 0.4.0 에서 꺼져 있고, 개발할 때 1 을 준 때만 켜진다", async () => {
  const { siteLoginOff } = await import("../server/site-login/sessions.ts");
  expect(siteLoginOff({})).toBe(true);
  expect(siteLoginOff({ IAMCEO_SITE_LOGIN: "0" })).toBe(true);
  expect(siteLoginOff({ IAMCEO_SITE_LOGIN: "1" })).toBe(false);
});
