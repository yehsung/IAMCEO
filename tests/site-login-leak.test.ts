// 비밀번호와 인증번호가 어디에도 남지 않는가. 지어낸 표식을 여러 길로 넣은 뒤 DB 의 모든 표, 자료 폴더의 모든 파일, 서버 기록, 팀장·비서에게 간 글, HTTP 답, 넣는 호출의 인자를 뒤진다.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeChrome } from "./site-browser-fixture.ts";
import { bytes, CODE, loginApi, loginFixture, ORIGIN, PASSWORD, until, WHO, type LoginFixture } from "./site-login-fixture.ts";

setDefaultTimeout(30_000);
/** 그대로, base64, 주소 꼴, JSON 의 \u 꼴. */
const shapes = (value: string) => [value, Buffer.from(value).toString("base64").replace(/=+$/, ""), encodeURIComponent(value), JSON.stringify(value).slice(1, -1).replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)];
const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const path = join(dir, name), s = statSync(path, { throwIfNoEntry: false }); return s?.isDirectory() ? files(path) : s?.isFile() ? [path] : []; });

function everything(t: LoginFixture, logs: string[], answers: string[]): Record<string, string> {
  const out: Record<string, string> = { "서버 기록": logs.join("\n"), "HTTP 답": answers.join("\n"), "팀장·비서에게 간 글": t.runner.sent.map(s => s.text).join("\n"), "지침": t.runner.starts.map(s => s.rules).join("\n") };
  for (const { name } of t.db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) {
    try { out[`표 ${name}`] = JSON.stringify(t.db.query(`SELECT * FROM "${name}"`).all(), (_k, v) => v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v); } catch { /* 보조 표 */ }
  }
  for (const path of [...files(t.home), ...files(t.work)]) out[`파일 ${path}`] = readFileSync(path).toString("latin1") + readFileSync(path, "utf8");
  return out;
}

test("성공, 틀림, 인증번호, 화면 보기, 오류, 잘못된 요청, 메모 어느 길로 넣어도 남지 않는다", async () => {
  const logs: string[] = [], answers: string[] = [], spies = (["log", "warn", "error", "info", "debug"] as const).map(k => spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(x => x instanceof Error ? `${x.stack} ${x.message}` : typeof x === "string" ? x : Bun.inspect(x)).join(" ")); }));
  const t = await loginFixture(), api = await loginApi(t);
  const read = async (res: Response) => { const body = await res.text(); answers.push(body); return { status: res.status, body: body ? JSON.parse(body) : null }; };
  const raw = async (path: string, head: unknown, secret: string, headers?: Record<string, string>) => read(await api.raw(path, head, secret, headers));
  const state = async (id: string) => (await read(await api.call("GET", `/api/site-logins/${id}`))).body;
  const wrong = `${PASSWORD}-틀림`;
  try {
    const card = await t.card(), at = `/api/site-logins/${card.id}`;
    const send = async (value: string, kind = "password") => { const s = await state(card.id); const r = await raw(`${at}/submit`, { attempt: s.attempt, origin: s.origin, kind, ...(kind === "password" ? { id: WHO } : {}), confirmNew: true }, value); await t.logins.idle(); return r; };
    expect((await send(wrong)).status).toBe(202);
    expect((await state(card.id)).reason).toBe("wrong");
    // 잘못된 요청: 머리에 비밀번호를 넣음, JSON 이 아님, 다른 종류의 몸, 너무 긴 몸, 줄바꿈이 든 값.
    expect((await raw(`${at}/submit`, { attempt: "a", origin: ORIGIN, kind: "password", password: PASSWORD }, PASSWORD)).status).toBe(400);
    expect((await raw(`${at}/submit`, `깨진 ${PASSWORD}`, PASSWORD)).status).toBe(400);
    expect((await read(await api.call("POST", `${at}/submit`, { password: PASSWORD }))).status).toBe(400);
    expect((await raw(`${at}/submit`, { attempt: "a" }, PASSWORD.repeat(500))).status).toBe(400);
    expect((await send(`${PASSWORD}\n둘째 줄`)).status).toBe(400);
    // 카드의 메모에 적은 비밀번호.
    for (const path of ["answer", "reanswer"]) expect((await read(await api.call("POST", `/api/decisions/${card.id}/${path}`, { choice: "done", note: `비번 ${PASSWORD}`, ...(path === "reanswer" ? { expectedVersion: "지난 판" } : {}) }))).body.code).toBe("site_login_no_note");
    expect((await read(await api.call("POST", `/api/decisions/${card.id}/answer`, { note: PASSWORD }))).body.code).toBe("site_login_no_note");
    // 브라우저가 값이 섞인 오류를 낸다.
    for (const where of ["put", "look"] as const) { t.site.breaks = where; await send(PASSWORD); expect(await state(card.id)).toMatchObject(where === "put" ? { phase: "unsure", reason: "unclear" } : { phase: "ended", reason: "failed" }); t.site.breaks = null; }
    // 화면 보기.
    const view = (await read(await api.call("POST", `${at}/view`, { width: 390, height: 700 }))).body, key = { "x-site-login-key": view.key };
    t.site.focus = { origin: ORIGIN, password: true };
    expect((await raw(`${at}/text`, { origin: ORIGIN, hidden: true, confirmNew: true }, PASSWORD, key)).status).toBe(204);
    t.site.breaks = "put";
    expect((await raw(`${at}/text`, { origin: ORIGIN, hidden: true }, PASSWORD, key)).status).toBe(503);
    t.site.breaks = null;
    // 인증번호까지 끝낸다.
    t.site.needsCode = true;
    await send(PASSWORD);
    expect((await state(card.id)).phase).toBe("code");
    await send(CODE, "code");
    expect((await state(card.id)).phase).toBe("done");
    await until(() => t.runner.textsTo(t.lead.id).some(x => x.includes("로그인이 끝났다")) || t.store.listPending(t.lead.id).some(d => d.text.includes("로그인이 끝났다")), "팀장에게 알림");
    for (const path of ["/api/projects", `/api/projects/${t.project.id}/messages`, "/api/state"]) answers.push(await (await api.call("GET", path)).text());
    t.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
    // 받은 값은 제대로 갔고, 건네진 바이트는 모두 0 이다.
    expect(t.site.handed.length).toBeGreaterThanOrEqual(6);
    expect(t.site.handed.every(b => b.length > 0 && b.every(x => x === 0))).toBe(true);
    const all = everything(t, logs, answers);
    // 뒤지는 눈이 실제로 보는지: 있어야 할 글은 찾는다.
    expect(all["표 server_cards"]).toContain(ORIGIN);
    expect(all["서버 기록"]).toContain("[site-login]");
    const found = Object.entries(all).flatMap(([where, text]) => [["비밀번호", PASSWORD], ["아이디", WHO], ["인증번호", CODE]].flatMap(([name, value]) => shapes(value!).some(s => text.includes(s) || text.includes(Buffer.from(s).toString("latin1"))) ? [`${name}: ${where}`] : []));
    expect(found).toEqual([]);
  } finally { await api.stop(); for (const spy of spies) spy.mockRestore(); }
});

// 진짜 브라우저 대신 같은 명령을 받는 가짜를 관에 물려, 비밀 값이 프로세스의 인자·환경·디스크에 실리지 않는지 본다.
test("넣는 호출: 비밀 값은 관으로 한 번만 가고 인자·환경·기록·프로필에는 없다", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-leak-"))), logs: string[] = [], spies = (["log", "warn", "error"] as const).map(k => spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }));
  const chrome = new FakeChrome(), browser = chrome.browser(home);
  try {
    const tab = await browser.session(), secret = bytes(PASSWORD);
    expect((await tab.open(`${ORIGIN}/`)).origin).toBe(ORIGIN);
    expect(await tab.fillId({ mark: "abc", origin: ORIGIN, id: WHO, press: false })).toBe("sent");
    expect(await tab.put({ field: "pw", mark: "abc", origin: ORIGIN }, secret)).toBe("sent");
    // 관이 넣다가 화면이 사라져도 오류 글에 값이 없다.
    chrome.failInsert = true;
    const error = await tab.put({ field: "pw", mark: "abc", origin: ORIGIN }, bytes(PASSWORD)).then(r => r, e => `${(e as Error).stack} ${(e as Error).message}`);
    expect(String(error)).not.toContain(PASSWORD);
    await tab.close();
    const holds = chrome.lines.filter(line => line.includes(PASSWORD));
    expect(holds.length).toBeGreaterThanOrEqual(1);
    // 떨어진 세계의 우리 함수에 첫 인자로만 간다. '초점이 있는 곳에 치라'고 시키면 다른 사이트의 틀이 초점을 뺏어 받아 간다.
    for (const line of holds) { const { method, params } = JSON.parse(line); expect([method, params.arguments[0].value, line.split(PASSWORD).length]).toEqual(["Runtime.callFunctionOn", PASSWORD, 2]); expect(params.functionDeclaration).toStartWith("function typeField("); }
    expect(chrome.sent("Input.insertText")).toEqual([]);
    // 인자와 환경에는 비밀번호도 아이디도 없고, 환경에는 이 서버의 것이 하나도 넘어가지 않는다.
    expect(JSON.stringify(chrome.starts)).not.toContain(PASSWORD); expect(JSON.stringify(chrome.starts)).not.toContain(WHO);
    expect(Object.keys(chrome.starts[0]!.env).filter(key => /^(IAMCEO|CLAUDE|ANTHROPIC|CHROME)/.test(key))).toEqual([]);
    await browser.close();
    for (const path of files(home)) expect(readFileSync(path, "latin1"), path).not.toContain(Buffer.from(PASSWORD).toString("latin1"));
    expect(logs.join("\n")).not.toContain(PASSWORD); expect(logs.join("\n")).not.toContain(WHO);
  } finally { await browser.close(); for (const spy of spies) spy.mockRestore(); rmSync(home, { recursive: true, force: true }); }
});
