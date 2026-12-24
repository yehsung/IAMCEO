// 대화창에서 사이트 로그인을 진짜 Aside 와 이 컴퓨터의 가짜 화면으로 끝까지 돌려 본다: bun scripts/site-login-smoke.ts
// 계정은 지어낸 것이고 화면은 127.0.0.1 에 잠깐 띄운다. 새 탭을 뒤에서 열고 모두 닫는다. 다른 탭·저장된 비밀번호·방문 기록은 보지 않는다. 자동 시험(check.sh)에는 들어 있지 않다.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { siteLoginCardHandler } from "../server/cards/site-login.ts";
import { serverCards } from "../server/server-cards.ts";
import { AsideBrowser, PageFailed } from "../server/site-login/aside.ts";
import { SiteLogins } from "../server/site-login/sessions.ts";
import { Store } from "../server/store.ts";
import type { SiteLoginState } from "../shared/types.ts";

const ID = "tester-01", RIGHT = "지어낸-Pw!7$`\\'\"{}", CODE = "482913";
const html = (body: string, head = "") => new Response(`<!doctype html><meta charset=utf-8><title>가짜</title>${head}${body}`, { headers: { "content-type": "text/html; charset=utf-8" } });
const form = (note = "") => html(`<h1>로그인</h1>${note}<form method=post action=/login><input name=q placeholder=검색><input name=userId placeholder=아이디><input type=password name=userPw placeholder=비밀번호><button type=button>다른 계정으로 로그인</button><button>로그인</button></form><a href=/find>비밀번호 재설정</a>`);
const home = html.bind(null, `<h1>자료실</h1><a href=/logout>로그아웃</a>`);
let ahead = 0;
let mode: "plain" | "code" | "change" | "spa" | "two" | "mfa" | "leaky" = "plain", sid = "", stage = "", puts = 0;
const site = async (req: Request): Promise<Response> => {
  const url = new URL(req.url), signed = !!sid && (req.headers.get("cookie") ?? "").includes(`smoke=${sid}`);
  const go = (to: string, cookie?: string) => new Response(null, { status: 302, headers: { location: to, ...(cookie ? { "set-cookie": `smoke=${cookie}; Path=/; HttpOnly` } : {}) } });
  const enter = () => { sid = crypto.randomUUID(); return sid; };
  if (url.pathname === "/mfa/select") return html(`<h1>인증 방법 고르기</h1><button>문자로 받기</button><a href=/logout>로그아웃</a>`);
  if (stage === "half" && (url.pathname === "/data" || url.pathname === "/login" && req.method === "GET")) return go("/mfa/select");
  if (url.pathname === "/data") return signed ? home() : go("/login");
  if (url.pathname === "/home") return home();
  if (url.pathname === "/ask") return html(`<button style="width:100%;height:200px" onclick="document.body.dataset.a=confirm('계속할까요?')?'yes':'no';if(document.body.dataset.a==='yes')fetch('/yes')">누르기</button>`);
  if (url.pathname === "/yes") { stage = "yes"; return new Response(""); }
  if (url.pathname === "/code") {
    if (req.method === "POST") { const f = await req.formData(); return f.get("otp") === CODE ? go("/data", enter()) : html(`<p>번호가 다릅니다</p><form method=post action=/code><input name=otp placeholder=인증번호><button>확인</button></form>`); }
    return html(`<form method=post action=/code><input name=otp placeholder=인증번호><button>확인</button></form>`);
  }
  if (url.pathname === "/api") { puts++; const b = await req.json() as { i: string; p: string }; await Bun.sleep(300); const ok = b.i === ID && b.p === RIGHT; return new Response(ok ? "ok" : "no", { headers: ok ? { "set-cookie": `smoke=${enter()}; Path=/; HttpOnly` } : {} }); }
  if (url.pathname === "/login") {
    if (signed) return go("/data");
    if (req.method === "POST") {
      const f = await req.formData();
      if (mode === "two" && !f.has("userPw")) return html(`<form method=post action=/login><input type=hidden name=userId value="${ID}"><input type=password name=userPw><button>다음</button></form>`);
      puts++;
      if (f.get("userId") !== ID || f.get("userPw") !== RIGHT) return form("<p>아이디나 비밀번호가 다릅니다</p>");
      if (mode === "code") return go("/code");
      if (mode === "mfa") { stage = "half"; return go("/mfa/select"); }
      if (mode === "change") return html(`<h1>비밀번호 변경</h1><form><input type=password><input type=password autocomplete=new-password><input type=password><button>변경</button></form>`);
      return go("/data", enter());
    }
    if (mode === "leaky") return html(`<form method=post action=/login><input name=userId placeholder=아이디><input type=password name=userPw><button formaction="http://insecure.invalid/in">로그인</button></form>`);
    if (mode === "two") return html(`<form method=post action=/login><input name=email placeholder=이메일><button>다음</button></form>`);
    if (mode === "spa") return html(`<input id=uid placeholder=아이디><input id=pw type=password><button onclick="fetch('/api',{method:'POST',body:JSON.stringify({i:uid.value,p:pw.value})}).then(r=>r.text()).then(t=>{if(t==='ok')location.href='/data'})">로그인</button>`);
    return form();
  }
  if (url.pathname === "/framed") return html(`<h1>안에 든 로그인</h1><iframe width=500 height=400 src="http://127.0.0.1:${inner.port}/login"></iframe>`);
  return html("없음");
};
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: site }), inner = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: site });

const dir = mkdtempSync(join(tmpdir(), "iamceo-smoke-")), base = `http://127.0.0.1:${server.port}`;
const store = new Store(openDb(join(dir, "smoke.db")), new Bus()), project = store.createProject({ name: "시험", cwd: dir });
const lead = store.createMember({ projectId: project.id, handle: "data", name: "자료 팀장", kind: "worker" }), told: string[] = [];
const real = new AsideBrowser({ allowLocal: true }), before = await real.busy();
console.log("다른 aside 작업:", before ? "있음(이 시험은 막지 않고 넘어간다)" : "없음");
const browser = { available: () => real.available(), session: () => real.session(), busy: async () => null };
const logins = new SiteLogins({ store, browser, allowLocal: true, now: () => Date.now() + ahead, asked: () => {}, tell: (_id, text) => { told.push(text); } });
serverCards(store).register(siteLoginCardHandler(logins));
const bytes = (text: string) => new TextEncoder().encode(text);
let failed = 0;
const check = (name: string, ok: boolean, more: unknown = "") => { if (!ok) failed++; console.log(ok ? "통과" : "실패", name, ok ? "" : more); };
const settle = async (id: string): Promise<SiteLoginState> => { for (;;) { const s = await logins.state(id); if (s.phase !== "sending" && s.phase !== "checking") return s; await Bun.sleep(100); } };
const card = async (path = "/login") => {
  sid = ""; puts = 0; told.length = 0;
  // 같은 사이트를 10분 안에 다시 부탁하면 서버가 말린다. 카드마다 시계를 앞으로 돌린다.
  ahead += 11 * 60_000;
  const said = await logins.ask(lead, { login_url: base + path, return_url: `${base}/data`, reason: "자료 받기" });
  const open = store.listOpenDecisions(project.id).find(d => d.siteLogin);
  if (!open) throw new Error(said);
  return { id: open.id, decision: open };
};
const send = async (id: string, kind: "id" | "password" | "code", value: string, who?: string) => { const s = await logins.state(id); await logins.submit(id, { attempt: s.attempt, origin: s.origin, kind, ...(who ? { id: who } : {}), confirmNew: true }, bytes(value)); return settle(id); };
const drop = (id: string) => { store.setDecisionStatus(id, "closed"); return logins.sweep(); };
const started = Date.now();
try {
  { const c = await card(), d = c.decision.siteLogin!; check("카드의 주소와 칸은 화면에서 읽는다", d.origin === base && d.fields.id && d.fields.password && !d.viewOnly && d.from === undefined, d);
    let s = await send(c.id, "password", "틀린-값", ID); check("틀리면 다시 묻고 한 번만 보냈다", s.reason === "wrong" && s.wrong === 1 && puts === 1, [s, puts]);
    const at = Date.now(); s = await send(c.id, "password", RIGHT, ID); check(`맞으면 끝난다(${Date.now() - at}ms)`, s.phase === "done" && puts === 2 && told.length === 1, [s, puts, told]); }
  { mode = "code"; const c = await card(); let s = await send(c.id, "password", RIGHT, ID); check("인증번호 칸으로 바뀐다", s.phase === "code", s);
    s = await send(c.id, "code", "000000"); check("틀린 번호는 다시 묻는다", s.phase === "code" && s.reason === "wrong_code", s);
    s = await send(c.id, "code", CODE); check("번호까지 넣으면 끝난다", s.phase === "done", s); }
  { mode = "change"; const c = await card(), s = await send(c.id, "password", RIGHT, ID); check("비밀번호 바꾸기 화면을 틀렸다고 하지 않는다", s.phase === "unsure" && s.reason === "change_password" && s.wrong === 0, s); await drop(c.id); }
  { mode = "spa"; const c = await card(); let s = await send(c.id, "password", "틀린-값", ID); check("화면을 바꾸지 않는 사이트: 틀림", s.reason === "wrong" && puts === 1, [s, puts]);
    s = await send(c.id, "password", RIGHT, ID); check("화면을 바꾸지 않는 사이트: 됨", s.phase === "done", s); }
  { mode = "two"; const c = await card(); check("아이디만 묻는 화면", c.decision.siteLogin!.fields.id && !c.decision.siteLogin!.fields.password, c.decision.siteLogin);
    let s = await send(c.id, "id", "", ID); check("다음에 비밀번호를 묻는다", s.phase === "ready" && s.reason === "password_next" && s.fields.password && !s.fields.id, s);
    s = await send(c.id, "password", RIGHT); check("나눠 묻는 사이트도 끝난다", s.phase === "done", s); }
  { mode = "mfa"; const c = await card(), s = await send(c.id, "password", RIGHT, ID); check("인증 방법을 고르는 화면은 로그아웃 단추가 있어도 됐다고 하지 않는다", s.phase === "unsure" && s.reason === "unclear" && told.length === 0, [s, told]); stage = ""; await drop(c.id); }
  { mode = "leaky"; const c = await card(); check("단추가 https 가 아닌 곳으로 보내면 칸을 그리지 않는다", c.decision.siteLogin!.viewOnly === "insecure", c.decision.siteLogin); await drop(c.id);
    mode = "plain"; const d = await card(); mode = "leaky"; const s = await send(d.id, "password", RIGHT, ID); check("카드를 올린 뒤에 바뀌어도 넣지 않는다", s.phase === "ready" && s.viewOnly === "insecure" && puts === 0, [s, puts]); await drop(d.id); }
  { mode = "plain"; const tab = await real.session(); try { const gone = await tab.peek("http://127.0.0.1:1/login").then(look => look, error => error); check("열리지 않는 화면을 사이트의 화면으로 읽지 않는다", gone instanceof PageFailed, gone); } finally { await tab.close(); } }
  { mode = "plain"; const c = await card("/framed"); check("다른 주소의 프레임에 든 칸이면 그 프레임의 주소를 카드에 적는다", c.decision.siteLogin!.origin === `http://127.0.0.1:${inner.port}`, c.decision.siteLogin);
    const s = await send(c.id, "password", RIGHT, ID); check("프레임 안의 칸에도 넣는다", s.phase === "done" && puts === 1, [s, puts]); }
  { mode = "plain"; const c = await card(), { state, key } = await logins.view(c.id, { width: 390, height: 700 }, "a"); check("화면 보기", state.phase === "view", state);
    const f = await logins.frame(c.id, key, "a", 0); check("그림과 주소", !!f && f.image.length > 1_000 && f.origin === base && f.form === true, f && { ...f, image: f.image.length });
    let refused = ""; await logins.text(c.id, key, "a", { origin: base, hidden: true }, bytes(RIGHT)).catch(e => { refused = e.code; }); check("비밀번호 칸을 누르지 않으면 넣지 않는다", refused === "site_login_focus", refused);
    // 아이디 칸으로 옮겨 가며 넣는다: 검색 → 아이디 → 비밀번호.
    for (let i = 0; i < 2; i++) await logins.input(c.id, key, "a", { kind: "key", key: "tab" });
    const at = await logins.frame(c.id, key, "a", f!.seq); check("초점이 있는 칸을 안다", at?.focus?.origin === base && at.focus.password === false, at?.focus);
    await logins.text(c.id, key, "a", { origin: base, hidden: false }, bytes(ID));
    await logins.input(c.id, key, "a", { kind: "key", key: "tab" });
    await logins.text(c.id, key, "a", { origin: base, hidden: true }, bytes(RIGHT));
    await logins.input(c.id, key, "a", { kind: "key", key: "enter" }); await Bun.sleep(500);
    await logins.check(c.id, false); const s = await settle(c.id); check("눌러서 로그인하고 다 했어요", s.phase === "done" && puts === 1, [s, puts]); }
  { const tab = await real.session(); try { await tab.open(`${base}/ask`); await tab.size(390, 700); await tab.shot(); await tab.input({ kind: "tap", x: 0.5, y: 0.1 }); const shot = await tab.shot(); check("되묻는 창의 글을 보인다", shot.dialog === "계속할까요?" && stage === "", shot.dialog);
    await tab.input({ kind: "answer", ok: true }); await Bun.sleep(200); check("확인을 고르면 그 답으로 누른다", stage === "yes" && (await tab.shot()).dialog === null, stage); } finally { await tab.close(); } }
  { const c = await card(); await logins.answered(serverCards(store).get(c.id) as never); check("옛 앱: 로그인하지 않았으면 다시 연다", told.length === 0, told); await drop(c.id); }
} catch (error) { failed++; console.log("실패", error); } finally { await logins.close(); server.stop(true); inner.stop(true); store.db.close(); rmSync(dir, { recursive: true, force: true }); }
console.log(`${failed ? `실패 ${failed}건` : "모두 통과"} (${Date.now() - started}ms)`);
process.exit(failed ? 1 : 0);
