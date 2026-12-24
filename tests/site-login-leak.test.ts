// 비밀번호와 인증번호가 어디에도 남지 않는가. 지어낸 표식을 여러 길로 넣은 뒤 DB 의 모든 표, 자료 폴더의 모든 파일, 서버 기록, 팀장·비서에게 간 글, HTTP 답, 넣는 호출의 인자를 뒤진다.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsideBrowser } from "../server/site-login/aside.ts";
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

// 진짜 Aside 대신 같은 명령을 받는 가짜 실행 파일을 띄워, 비밀 값이 프로세스 인자·환경·쥔 세션에 실리지 않는지 본다.
test("넣는 호출: 비밀 값은 표준 입력으로만 가고 인자·환경·쥔 세션의 코드에는 없다", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-aside-"))), log = join(dir, "log.jsonl"), bin = join(dir, "aside");
  writeFileSync(join(dir, "fake.ts"), `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2), note = (o: unknown) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(o) + "\\n");
const frame = { origin: ${JSON.stringify(ORIGIN)}, path: "/", doc: 1, loaded: true, passwords: 1, id: true, code: false, codeBoxes: 0, change: false, logout: false, captcha: false, keypad: false, action: true, area: 100000 };
if (args[0] === "mcp") {
  note({ kind: "mcp", args, env: process.env });
  for await (const line of console) {
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    const code = m.params?.arguments?.code ?? ""; note({ kind: "code", code });
    const value = code.includes("iamTab.targetId }") ? { id: "TAB" } : code.includes("openTab") ? { frames: [frame] } : code.includes("r = 'sent'") ? { r: "sent" } : 1;
    console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "잡음\\nIAMCEO:" + JSON.stringify(value) }] } }));
  }
} else {
  const got = await new Response(Bun.stdin.stream()).bytes();
  note({ kind: "repl", args, env: process.env, sha: new Bun.CryptoHasher("sha256").update(got).digest("hex") });
  console.error("오류에 섞인 값 " + new TextDecoder().decode(got));
  console.log("화면 글 " + new TextDecoder().decode(got) + '\\nIAMCEO:{"r":"sent"}');
}`);
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(dir, "fake.ts"))} "$@"\n`);
  chmodSync(bin, 0o755);
  try {
    const tab = await new AsideBrowser({ bin }).session(), secret = bytes(PASSWORD);
    expect((await tab.open(`${ORIGIN}/`)).origin).toBe(ORIGIN);
    expect(await tab.fillId({ mark: "abc", origin: ORIGIN, id: WHO, press: false })).toBe("sent");
    expect(await tab.put({ field: "pw", mark: "abc", origin: ORIGIN }, secret)).toBe("sent");
    await tab.close();
    const rows = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as { kind: string; args?: string[]; sha?: string });
    const repl = rows.filter(r => r.kind === "repl");
    expect(repl).toHaveLength(1);
    expect(repl[0]!.sha).toBe(new Bun.CryptoHasher("sha256").update(PASSWORD).digest("hex"));
    expect(repl[0]!.args!.slice(0, 7)).toEqual(["repl", "--agent", "other", "--title", "사이트 로그인", "--secret", "v=-"]);
    expect(repl[0]!.args!.at(-1)).toContain("secret('v')");
    expect(readFileSync(log, "utf8")).not.toContain(PASSWORD);
    // 아이디는 쥔 세션의 코드(표준 입력)에만 있고 인자에는 없다.
    expect(JSON.stringify(rows.filter(r => r.args).map(r => r.args))).not.toContain(WHO);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
