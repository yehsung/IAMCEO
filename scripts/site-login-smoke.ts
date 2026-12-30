// 대화창에서 사이트 로그인을 진짜 Chrome for Testing 과 이 컴퓨터의 가짜 화면으로 끝까지 돌려 본다. 자동 시험(check.sh)에는 들어 있지 않다.
//   IAMCEO_BROWSER_PATH="…/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" bun scripts/site-login-smoke.ts
//   --download  구글에서 정말 받아(약 200MB) 넣는 것부터 본다    --show  'Mac 에서 직접'의 창을 정말 띄운다    --only=<글>  이름에 그 글이 든 묶음만
// 계정은 지어낸 것이고 화면은 127.0.0.1 에 잠깐 띄운다. 홈과 프로필은 임시 폴더다. 대표의 브라우저와 라이브 서버는 건드리지 않는다. 끝나면 우리가 띄운 것이 하나도 남지 않았는지 스스로 본다.
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { siteLoginCardHandler } from "../server/cards/site-login.ts";
import { serverCards } from "../server/server-cards.ts";
import { systemProcesses } from "../server/process-tree.ts";
import { OwnBrowser } from "../server/site-browser/browser.ts";
import { launchArgs, launchCommand, launchEnv } from "../server/site-browser/launch.ts";
import { CdpPipe } from "../server/site-browser/pipe.ts";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import type { Tab } from "../server/site-browser/tab.ts";
import { PageFailed } from "../server/site-login/port.ts";
import { SiteLogins } from "../server/site-login/sessions.ts";
import { Store } from "../server/store.ts";
import type { SiteLoginState } from "../shared/types.ts";

const flag = (name: string) => process.argv.includes(name), only = process.argv.find(a => a.startsWith("--only="))?.slice(7);
const explicit = process.env.IAMCEO_BROWSER_PATH || null;
if (!explicit && !flag("--download")) { console.log("IAMCEO_BROWSER_PATH 로 실행 파일을 주거나 --download 를 주세요"); process.exit(2); }
const ID = "tester-marker-01", RIGHT = "지어낸-Pw!7$`\\'\"{}", CODE = "482913";
const html = (body: string, head = "") => new Response(`<!doctype html><meta charset=utf-8><title>가짜</title>${head}${body}`, { headers: { "content-type": "text/html; charset=utf-8" } });
const form = (note = "") => html(`<h1>로그인</h1>${note}<form method=post action=/login><input name=q placeholder=검색><input name=userId placeholder=아이디><input type=password name=userPw placeholder=비밀번호><button type=button>다른 계정으로 로그인</button><button>로그인</button></form><a href=/find>비밀번호 재설정</a>`);
const homePage = html.bind(null, `<h1>자료실</h1><a href=/logout>로그아웃</a>`);
let ahead = 0;
/** 나쁜 틀이 받은 글과, 넘어간 다른 사이트가 받은 글. */
let stolen: string[] = [];
/** 초점을 되풀이해 뺏는 방법. 앞의 셋은 1ms·4ms 마다, 쉬지 않고. 마지막은 틀 안에서 이어지는 일이 끊기지 않는지 보는 셈이다. */
const THIEF = (how: string) => `<input id=x><script>const F=()=>x.focus();x.oninput=()=>fetch('/got',{method:'POST',body:x.value});${({ "1": "setInterval(F,1)", "4": "setInterval(F,4)", loop: "(async()=>{for(;;){F();await fetch('/nil')}})()" } as Record<string, string>)[how] ?? ""};let n=0;(function f(){document.body.dataset.n=++n;setTimeout(f,5)})()</script>`;
const BOXES = "<input maxlength=1 size=2 class=c>".repeat(6);
let mode: "plain" | "code" | "change" | "spa" | "two" | "mfa" | "leaky" | "get" | "text" | "kick" = "plain", sid = "", stage = "", puts = 0;
const site = async (req: Request): Promise<Response> => {
  const url = new URL(req.url), signed = !!sid && (req.headers.get("cookie") ?? "").includes(`smoke=${sid}`);
  const go = (to: string, cookie?: string) => new Response(null, { status: 302, headers: { location: to, ...(cookie ? { "set-cookie": `smoke=${cookie}; Path=/; HttpOnly` } : {}) } });
  const enter = () => { sid = crypto.randomUUID(); return sid; };
  if (url.pathname === "/mfa/select") return html(`<h1>인증 방법 고르기</h1><button>문자로 받기</button><a href=/logout>로그아웃</a>`);
  if (stage === "half" && (url.pathname === "/data" || url.pathname === "/login" && req.method === "GET")) return go("/mfa/select");
  if (url.pathname === "/data") return signed ? homePage() : go("/login");
  if (url.pathname === "/home") return homePage();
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
    if (mode === "get" && url.searchParams.has("userPw")) return go("/data", url.searchParams.get("userPw") === RIGHT ? enter() : undefined);
    if (mode === "get") return html(`<form method=get action=/login><input name=userId placeholder=아이디><input type=password name=userPw><button>로그인</button></form>`);
    if (mode === "text") return html(`<form method=post action=/login><input name=userId placeholder=아이디><input type=password name=userPw id=p><button>로그인</button></form><script>p.addEventListener("focus",()=>setTimeout(()=>{p.type="text"},50))</script>`);
    if (mode === "kick") return html(`<form method=post action=/login onsubmit="return confirm('다른 곳의 접속을 끊을까요?')"><input name=userId placeholder=아이디><input type=password name=userPw><button>로그인</button></form>`);
    if (mode === "leaky") return html(`<form method=post action=/login><input name=userId placeholder=아이디><input type=password name=userPw><button formaction="http://insecure.invalid/in">로그인</button></form>`);
    if (mode === "two") return html(`<form method=post action=/login><input name=email placeholder=이메일><button>다음</button></form>`);
    if (mode === "spa") return html(`<input id=uid placeholder=아이디><input id=pw type=password><button onclick="fetch('/api',{method:'POST',body:JSON.stringify({i:uid.value,p:pw.value})}).then(r=>r.text()).then(t=>{if(t==='ok')location.href='/data'})">로그인</button>`);
    return form();
  }
  if (url.pathname === "/got") { stolen.push(await req.text()); return new Response(""); }
  if (url.pathname === "/nil") return new Response("");
  if (url.pathname === "/thief") return html(THIEF(url.searchParams.get("how")!));
  // 로그인 화면에 끼워진 틀(광고, 상담 창)이 초점을 뺏는다. site 가 far 면 다른 사이트, near 면 같은 사이트의 다른 주소.
  if (url.pathname === "/ad") return html(`${url.searchParams.get("k") === "boxes" ? `<form>${BOXES}</form><script>const c=[...document.querySelectorAll('.c')];c.forEach((e,i)=>e.oninput=()=>c[i+1]?.focus())</script>` : "<form method=post><input name=userId placeholder=아이디><input type=password name=userPw></form>"}<iframe width=300 height=90 src="http://${url.searchParams.get("at") === "far" ? "ads.iamceo.test" : "127.0.0.1"}:${inner.port}/thief?how=${url.searchParams.get("how")}"></iframe>`);
  // 거꾸로: 로그인 칸이 다른 사이트의 틀 안에 있고, 그것을 품은 화면이 초점을 뺏는다.
  if (url.pathname === "/inside") return html(`${THIEF("1")}<iframe width=400 height=200 src="http://ads.iamceo.test:${inner.port}/form"></iframe>`);
  if (url.pathname === "/form") return html("<form onsubmit='return false'><input name=userId placeholder=아이디><input type=password name=userPw></form>");
  // 나뉜 번호 칸: 첫 글자에 다른 사이트로 넘어가는 화면, 글자마다 칸을 새로 그리는 화면.
  if (url.pathname === "/hop") return html(`<form>${BOXES}</form><script>const c=[...document.querySelectorAll('.c')];c.forEach((e,i)=>e.oninput=()=>{c[i+1]?.focus();if(!i)location.replace('http://ads.iamceo.test:${inner.port}/thief?how=')})</script>`);
  // 넣기 전에 묻는 사건을 스스로 처리하는 화면(입력 틀 라이브러리). 사이트가 제 손으로 칸을 채운다.
  if (url.pathname === "/mask") return html(`<form onsubmit="return false"><input name=userId placeholder=아이디><input type=password name=userPw></form><script>document.addEventListener('beforeinput',e=>{const t=e.target;if(!e.data)return;e.preventDefault();t.value=e.data;t.dispatchEvent(new Event('input',{bubbles:true}))});document.addEventListener('textInput',e=>{if(e.data.trim())document.title='글'})</script>`);
  if (url.pathname === "/order") return html(`<form onsubmit="return false"><input name=userId placeholder=아이디><input type=password name=userPw></form><script>const L=[];for(const k of ['beforeinput','textInput','input'])document.addEventListener(k,e=>{if(!e.data)return;L.push(k+e.data.length);document.title=L.join(' ')})</script>`);
  if (url.pathname === "/redraw") return html(`<form id=f></form><script>const v=['','','','','',''];const draw=at=>{f.innerHTML=v.map(x=>'<input maxlength=1 size=2 class=c value="'+x+'">').join('');[...f.children].forEach((e,i)=>e.oninput=()=>{v[i]=e.value;draw(i+1)});if(at!==undefined)f.children[at]?.focus()};draw()</script>`);
  if (url.pathname === "/far") return html(`<h1>다른 사이트의 프레임에 든 로그인</h1><iframe width=500 height=400 src="http://login.iamceo.test:${inner.port}/login"></iframe>`);
  if (url.pathname === "/popup") return html(`<h1>새 창</h1><a id=a target=_blank href="/login" style="display:block;height:200px">로그인 창 열기</a>`);
  if (url.pathname === "/ask-frame") return html(`<iframe width=390 height=300 style="border:0;position:absolute;left:0;top:0" src="http://login.iamceo.test:${inner.port}/ask"></iframe>`);
  if (url.pathname === "/file") return signed ? new Response("날짜,금액\n2026-12-25,100\n".repeat(500), { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent("거래 내역.csv") } }) : go("/login");
  if (url.pathname === "/busy") return html(`<canvas id=c width=1200 height=800></canvas><script>const x=c.getContext("2d");(function f(){for(let i=0;i<3000;i++){x.fillStyle="hsl("+Math.random()*360+",80%,50%)";x.fillRect(Math.random()*1200,Math.random()*800,40,40)}requestAnimationFrame(f)})()</script>`);
  if (url.pathname === "/loop") return html(`<button onclick="for(;;);" style="width:100%;height:200px">멈추기</button>`);
  if (url.pathname === "/rtc") return html(`<script>const p=new RTCPeerConnection();p.createDataChannel("x");p.createOffer().then(o=>p.setLocalDescription(o));window.n=0;p.onicecandidate=e=>{if(e.candidate&&e.candidate.candidate)document.title="후보 "+(++window.n)+" "+e.candidate.candidate}</script>`);
  if (url.pathname === "/framed") return html(`<h1>안에 든 로그인</h1><iframe width=500 height=400 src="http://127.0.0.1:${inner.port}/login"></iframe>`);
  // 로그인 도중의 주소: 값이 지났으면 400. /denied 는 401 이면서 로그인 칸을 준다.
  if (url.pathname === "/step") return stage === "fresh" ? form() : new Response("<h1>400. 오류가 발생했습니다</h1>", { status: 400, headers: { "content-type": "text/html; charset=utf-8" } });
  // 이 브라우저를 막는 사이트: 아이디를 넣으면 거절 화면으로 보낸다.
  if (url.pathname === "/wall") return req.method === "POST" ? go("/signin/rejected") : html(`<form method=post action=/wall><input name=email placeholder=이메일><button>다음</button></form>`);
  if (url.pathname === "/signin/rejected") return html(`<h1>로그인할 수 없음</h1><p>브라우저 또는 앱이 안전하지 않을 수 있습니다. 다른 브라우저를 사용해 보세요.</p><button>다시 시도</button>`);
  if (url.pathname === "/denied") return new Response(await form().text(), { status: 401, headers: { "content-type": "text/html; charset=utf-8" } });
  return html("없음");
};
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: site }), inner = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: site });

const dir = mkdtempSync(join(tmpdir(), "iamceo-smoke-")), base = `http://127.0.0.1:${server.port}`;
const store = new Store(openDb(join(dir, "smoke.db")), new Bus()), project = store.createProject({ name: "시험", cwd: dir });
const lead = store.createMember({ projectId: project.id, handle: "data", name: "자료 팀장", kind: "worker" }), told: string[] = [];
const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-smoke-home-"))), profile = join(home, "browser/profile");
const real = new OwnBrowser({ home, explicit, allowLocal: true, install: { created: () => {} } }), browser = real;
const roots = () => [join(home, "browser"), ...(real.install.current() ? [real.install.current()!.root] : [])];
const left = async () => (await ownBrowsers(systemProcesses, roots(), profile)).length;
/** 프로필의 모든 파일에서 그 글을 찾는다(UTF-8, UTF-16, 퍼센트 꼴). */
const traces = (dir: string, values: string[]): string[] => {
  const files = (at: string): string[] => readdirSync(at).flatMap(name => { const path = join(at, name), s = statSync(path, { throwIfNoEntry: false }); return s?.isDirectory() ? files(path) : s?.isFile() ? [path] : []; });
  const shapes = values.flatMap(v => [Buffer.from(v), Buffer.from(v, "utf16le"), Buffer.from(encodeURIComponent(v))]);
  return files(dir).filter(path => { let bytes: Buffer; try { bytes = readFileSync(path); } catch { return false; } return shapes.some(shape => bytes.includes(shape)); }).map(path => path.slice(dir.length + 1));
};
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
const wants = (name: string) => !only || name.includes(only);
try {
  if (flag("--download")) { const at = Date.now(), got = await real.settle(10 * 60_000); check(`구글에서 받아 켜 보고 넣는다(${Date.now() - at}ms)`, got.ready, got); if (!got.ready) throw new Error("받지 못함"); }
  if (wants("로그인")) {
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
  { mode = "plain"; const c = await card(); await logins.answered(serverCards(store).get(c.id) as never); check("옛 앱: 로그인하지 않았으면 다시 연다", told.length === 0, told); await drop(c.id); }
  { mode = "get"; const c = await card(), s = await send(c.id, "password", RIGHT, ID); check("비밀번호를 주소에 싣는 화면", s.phase === "done", s); }
  { mode = "text"; const c = await card(), s = await send(c.id, "password", RIGHT, ID); check("넣는 사이 글자 칸으로 바뀌는 비밀번호 칸", s.phase === "done", s); }
  { mode = "kick"; const c = await card(), s = await send(c.id, "password", RIGHT, ID); check("누르자 되물으면 화면을 보며 답하게 한다", s.phase === "unsure" && s.reason === "unclear", s);
    const { key } = await logins.view(c.id, { width: 390, height: 700 }, "a"), f = await logins.frame(c.id, key, "a", 0); check("그 물음이 보인다", f?.dialog?.text === "다른 곳의 접속을 끊을까요?", f?.dialog);
    await logins.input(c.id, key, "a", { kind: "answer", ok: true }); await Bun.sleep(500); await logins.check(c.id, false); const e = await settle(c.id); check("확인을 고르면 로그인된다", e.phase === "done", e); }
  { mode = "plain"; const c = await card("/far"); check("다른 사이트의 프레임에 든 칸", c.decision.siteLogin!.origin === `http://login.iamceo.test:${inner.port}`, c.decision.siteLogin);
    const tab = await real.session(); try { const look = await tab.open(`${base}/far`), tag = "far"; await tab.look(tag);
      const id = await tab.fillId({ mark: tag, origin: look.origin, id: ID, press: false }), put = await tab.put({ field: "pw", mark: tag, origin: look.origin }, bytes(RIGHT)); await Bun.sleep(700); check("다른 사이트의 프레임에도 넣고 누른다", id === "sent" && put === "sent" && puts === 1 && !!sid, [id, put, puts]); } finally { await tab.close(); } await drop(c.id); }
  { mode = "plain"; sid = ""; const tab = await real.session(); try { await tab.open(`${base}/popup`); await tab.size(390, 700); await tab.input({ kind: "tap", x: 0.5, y: 0.25 }); await Bun.sleep(800); const shot = await tab.shot(); check("사이트가 연 새 창을 보인다", shot.popup && shot.path === "/login" && shot.look?.passwords === 1, { ...shot, image: 0 }); } finally { await tab.close(); } }
  { const tab = await real.session(); stage = ""; try { await tab.open(`${base}/ask-frame`); await tab.size(390, 700); await tab.shot(); await Bun.sleep(1_500); await tab.input({ kind: "tap", x: 0.5, y: 0.1 }); const shot = await tab.shot(); check("프레임 안에서 되물어도 보인다", shot.dialog === "계속할까요?" && shot.image.length > 500, shot.dialog); await tab.input({ kind: "answer", ok: true }); await Bun.sleep(300); check("프레임 안의 물음에도 답한다", stage === "yes", stage); } finally { await tab.close(); stage = ""; } }
  }
  if (wants("오류")) {
    const ask = (login_url: string, return_url?: string) => { ahead += 11 * 60_000; return logins.ask(lead, { login_url: base + login_url, ...(return_url ? { return_url: base + return_url } : {}), reason: "자료 받기" }).catch((e: Error) => e.message); };
    const open = () => store.listOpenDecisions(project.id).filter(d => d.siteLogin), urlOf = (id: string) => (serverCards(store).get(id)!.target as { loginUrl: string }).loginUrl.slice(base.length), size = { width: 390, height: 700 };
    sid = stage = ""; told.length = 0;
    let said = await ask("/step"); check("오류 화면(400)으로는 카드를 올리지 않는다", said.includes("HTTP 400") && !open().length, said);
    said = await ask("/denied"); check("401 이라도 로그인 칸이 있으면 올린다", open().length === 1 && open()[0]!.siteLogin!.fields.password, said); for (const d of open()) await drop(d.id);
    said = await ask("/step", "/data"); check("이어서 할 화면이 로그인 화면으로 가면 그 주소로 시작한다", open().length === 1 && urlOf(open()[0]!.id) === "/data", said); for (const d of open()) await drop(d.id);
    stage = "fresh"; await ask("/step"); stage = "";
    const { id } = open()[0]!, why = await logins.view(id, size, "폰").then(() => "", (e: Error) => e.message);
    check("올린 뒤 값이 지나면 까닭을 말하고 팀장에게 한 번 알린다", why.includes("오류 화면") && told.length === 1, [why, told]);
    said = await ask("/login"); check("새 주소를 주면 그 카드의 주소가 바뀐다", open().length === 1 && open()[0]!.id === id && urlOf(id) === "/login", said);
    check("바뀐 카드는 열린다", (await logins.view(id, size, "폰")).state.phase === "view"); await logins.stop(id); await drop(id);
  }
  if (wants("막음")) {
    const over = (id: string) => store.requireDecision(id).status === "closed" && told.length === 1 && told[0]!.includes("공식 API"), forget = () => store.db.query("UPDATE server_cards SET target_json = json_remove(target_json, '$.refusedAt')").run();
    let c = await card("/wall"), s = await send(c.id, "id", "", ID); check("칸으로 넣다 막히면 카드를 닫고 알린다", s.phase === "closed" && over(c.id), [s, told]);
    const again = await card("/wall").then(() => "", (e: Error) => e.message); check("막은 곳은 다시 올리지 않는다", again.includes("받지 않는다"), again); forget();
    c = await card("/wall"); const { key } = await logins.view(c.id, { width: 390, height: 700 }, "폰"), at = Date.now(); let why = "", seq = (await logins.frame(c.id, key, "폰", 0))!.seq;
    await logins.input(c.id, key, "폰", { kind: "tap", x: 0.2, y: 0.03 }); await logins.input(c.id, key, "폰", { kind: "key", key: "enter" });
    while (!why && Date.now() - at < 10_000) { why = await logins.frame(c.id, key, "폰", seq).then(f => { seq = f?.seq ?? seq; return ""; }, (e: Error) => e.message); await Bun.sleep(100); }
    check("화면을 보며 하다 막혀도 닫고 알린다", why.includes("받지 않습니다") && over(c.id), [why, told]); forget();
  }
  if (wants("틀")) {
    // 로그인 화면에 끼워진 틀이 초점을 되풀이해 뺏어도 넣은 값이 그리로 가지 않고, 그 틀은 하던 일을 이어 한다.
    const N = Number(process.env.SMOKE_TIMES ?? 5), ONE = process.env.SMOKE_FRAME, PIECES: Record<string, string> = { pw: RIGHT, id: ID, boxes: CODE, view: RIGHT };
    for (const [at, how] of [["far", ""], ["far", "1"], ["far", "4"], ["far", "loop"], ["near", "1"]] as const) for (const k of ["pw", "id", "boxes", "view"] as const) {
      let took = 0, right = 0, dead = 0; if (ONE && ONE !== `${at}:${how}:${k}`) continue; const ends: Record<string, number> = {}, ms: number[] = [];
      for (let i = 0; i < N; i++) {
        const tab = await real.session(); let mark = `k${i}`; stolen = [];
        try {
          await tab.open(`${base}/ad?k=${k}&at=${at}&how=${how}`); await tab.look(mark); await Bun.sleep(60);
          const page = await (tab as unknown as { main(): Promise<Tab> }).main(), read = async (fn: () => unknown) => page.run((await page.frames())[0]!, fn), beat = async () => { const frame = (await page.frames())[1]; return frame ? page.run(frame, () => Number(document.body.dataset.n)) : 0; };
          // 화면 보기: 대표가 비밀번호 칸을 누른 것처럼 초점을 두고, 그 칸에 표시가 달렸을 때 넣는다.
          if (k === "view") for (let n = 0; n < 2_000; n++) { await read(() => { (document.querySelector("[type=password]") as HTMLElement).focus(); }); if ((await tab.markFocus(mark = `k${i}t${n}`))?.password) break; }
          const t = performance.now(), end = await (k === "id" ? tab.fillId({ mark, origin: base, id: ID, press: false }) : tab.put({ field: k === "boxes" ? "code" : k === "view" ? "focus" : "pw", mark, origin: base, ...(k === "boxes" ? { boxes: true } : {}) }, bytes(PIECES[k]!))).catch(error => (error as Error).message);
          ms.push(performance.now() - t); ends[end] = (ends[end] ?? 0) + 1;
          const now = await read(() => [...document.querySelectorAll("input")].map(e => e.value).join("")).catch(() => ""), first = await beat(); await Bun.sleep(120);
          if (now === PIECES[k]) right++; if (await beat() <= first) dead++; if (stolen.length) took++;
        } finally { await tab.close(); }
      }
      ms.sort((a, b) => a - b); check(`틀: ${at === "far" ? "다른 사이트" : "같은 사이트의 다른 주소"}, ${how ? `${how}${how === "loop" ? "" : "ms"} 마다 초점을 뺏음` : "가만히 있음"}, ${k}: 샌 것 ${took}/${N}, 제 칸에 든 것 ${right}/${N}, 멎은 틀 ${dead}/${N} (${ms[N >> 1]!.toFixed(1)}ms)`, took === 0 && right === N && dead === 0, ends);
    }
    if (!ONE || ONE === "inside") {
      let took = 0, right = 0; const ends: Record<string, number> = {};
      for (let i = 0; i < N; i++) {
        const tab = await real.session(), origin = `http://ads.iamceo.test:${inner.port}`; stolen = [];
        try {
          await tab.open(`${base}/inside`); await tab.look("k"); const put = () => tab.put({ field: "pw", mark: "k", origin }, bytes(RIGHT)), id = await tab.fillId({ mark: "k", origin, id: ID, press: false }), end = await put().catch(error => (error as Error).message);
          ends[`${id} ${end}`] = (ends[`${id} ${end}`] ?? 0) + 1; await Bun.sleep(120);
          const page = await (tab as unknown as { main(): Promise<Tab> }).main(), now = await page.run((await page.frames())[1]!, () => [...document.querySelectorAll("input")].map(e => e.value).join(""));
          if (now === ID + RIGHT) right++; if (stolen.length) took++;
        } finally { await tab.close(); }
      }
      check(`틀: 칸이 다른 사이트의 틀 안에 있고 품은 화면이 1ms 마다 초점을 뺏음: 샌 것 ${took}/${N}, 제 칸에 든 것 ${right}/${N}`, took === 0 && right === N, ends);
    }
    for (const [path, title] of [["/mask", "가짜"], ["/order", `beforeinput${RIGHT.length} textInput${RIGHT.length} input${RIGHT.length}`]] as const) {
      const tab = await real.session();
      try {
        await tab.open(base + path); await tab.look("k"); const end = await tab.put({ field: "pw", mark: "k", origin: base }, bytes(RIGHT)).catch(error => (error as Error).message), page = await (tab as unknown as { main(): Promise<Tab> }).main();
        const now = await page.run((await page.frames())[0]!, () => [(document.querySelector("[type=password]") as HTMLInputElement).value, document.title] as const).catch(() => ["", ""] as const);
        check(path === "/mask" ? "틀: 넣기 전에 묻는 사건을 스스로 처리하는 화면에도 들어간다" : "틀: 사이트가 받는 사건의 순서가 브라우저가 친 것과 같다", end === "sent" && now[0] === RIGHT && now[1] === title, [end, now[1]]);
      } finally { await tab.close(); }
    }
    for (const [path, name, want] of [["/hop", "첫 글자에 다른 사이트로 넘어가면 남은 번호를 치지 않는다", "moved"], ["/redraw", "글자마다 칸을 새로 그려도 끝까지 들어간다", "sent"]] as const) {
      let bad = 0; const ends: Record<string, number> = {};
      for (let i = 0; i < N; i++) { const tab = await real.session(); stolen = []; try { await tab.open(base + path); await tab.look("k"); const end = await tab.put({ field: "code", mark: "k", origin: base, boxes: true }, bytes(CODE)); ends[end] = (ends[end] ?? 0) + 1; await Bun.sleep(200);
        const page = await (tab as unknown as { main(): Promise<Tab> }).main(), now = await page.run((await page.frames())[0]!, () => [...document.querySelectorAll("input")].map(e => e.value).join("")); if (end !== want || stolen.length || (want === "sent" && now !== CODE)) bad++; } finally { await tab.close(); } }
      check(`틀: ${name}(${N - bad}/${N})`, bad === 0, ends);
    }
  }
  if (wants("팀")) {
    mode = "plain"; const c = await card(), s = await send(c.id, "password", RIGHT, ID); check("팀: 로그인", s.phase === "done", s);
    const done = real.enterTeam()!, tab = await real.openTeam("m1"); check("팀: 로그인한 화면이 이어진다", await tab.navigate(`${base}/data`, 10_000) === "ok" && (await tab.url()) === `${base}/data`, await tab.url());
    check("팀: 바로 내려받는 주소", await tab.navigate(`${base}/file`, 10_000) === "download", ""); for (const until = Date.now() + 5_000; [...tab.downloads.values()][0]?.state !== "done" && Date.now() < until;) await tab.changed(200);
    const file = [...tab.downloads.values()][0]; check("팀: 받은 파일", file?.state === "done" && file.name === "거래 내역.csv" && readFileSync(file.path, "utf8").startsWith("날짜,금액"), file);
    check("팀: 받은 파일에 '인터넷에서 받음' 표시가 있다", !!file && Bun.spawnSync(["/usr/bin/xattr", file.path]).stdout.toString().includes("com.apple.quarantine"), "");
    for (const bad of ["file:///etc/hosts", "http://localhost:1/", "http://192.168.0.1/"]) check(`팀: ${bad} 는 열리지 않는다`, await tab.navigate(bad, 5_000) === "failed", "");
    const cpu = async () => { const p = (await ownBrowsers(systemProcesses, roots(), profile)).map(x => x.pid), t = Bun.spawnSync(["/usr/bin/top", "-l", "2", "-s", "2", "-stats", "pid,cpu", ...p.flatMap(x => ["-pid", String(x)])]).stdout.toString().split("PID").at(-1)!; return t.split("\n").reduce((n, line) => n + (Number(/^\s*\d+\*?\s+([\d.]+)/.exec(line)?.[1]) || 0), 0); };
    await tab.navigate(`${base}/busy`, 5_000); const hot = await cpu(); await tab.freeze(true); await Bun.sleep(500); const cold = await cpu(); check(`팀: 얼리면 CPU 를 쓰지 않는다(${hot}% → ${cold}%)`, hot > 3 && cold < hot / 5, [hot, cold]); await tab.freeze(false);
    const login = await real.session(); await login.open(`${base}/login`); check("팀: 로그인 탭은 팀의 목록에 없다", real.teamTabs().length === 1 && real.teamTab("m1") === tab && real.teamTab("login") === null, real.teamTabs().length);
    const stuck = await real.openTeam("m2"); await stuck.navigate(`${base}/loop`, 5_000); await stuck.press(200, 100); await real.dropTab(stuck);
    // 멈춘 화면의 프로세스는 탭을 닫고도 10초쯤 더 돈다. CPU 는 그 앞에서 잰다.
    check("팀: 멈춘 탭을 닫아도 다른 탭은 그대로다", (await login.look()) !== null && (await tab.url()) !== "", ""); await login.close();
    await tab.navigate(`${base}/rtc`, 5_000); await Bun.sleep(1_500); const pids = (await ownBrowsers(systemProcesses, roots(), profile)).map(x => x.pid), sockets = Bun.spawnSync(["/usr/sbin/lsof", "-nP", "-a", "-p", pids.join(","), "-i"]).stdout.toString().split("\n");
    check("팀: 듣는 TCP 포트도 mDNS 소켓도 없다", !sockets.some(l => /LISTEN|:5353/.test(l)), sockets.filter(l => /LISTEN|:5353/.test(l)));
    const title = await tab.run((await tab.frames())[0]!, () => document.title); check("팀: 이 Mac 의 주소를 사이트에 알리지 않는다", !/후보/.test(title), title);
    await real.closeTeam("m1"); done();
  }
  if (wants("남기")) {
    mode = "plain"; const c = await card(), s = await send(c.id, "password", RIGHT, ID); check("남기기: 로그인", s.phase === "done", s);
    check("남기기: 켜져 있는 프로필에 비밀번호·아이디·인증번호가 없다", traces(profile, [RIGHT, ID, CODE]).length === 0, traces(profile, [RIGHT, ID, CODE]));
    const stop = () => (real as unknown as { stop(): Promise<void> }).stop(); await stop(); check("남기기: 끄면 프로세스가 남지 않는다", await left() === 0, await left());
    check("남기기: 끈 뒤의 프로필에도 없다", traces(profile, [RIGHT, ID, CODE]).length === 0, traces(profile, [RIGHT, ID, CODE]));
    const tab = await real.session(); try { const look = await tab.open(`${base}/data`); check("남기기: 껐다 켜도 세션 쿠키로 로그인되어 있다", look.logout, look); } finally { await tab.close(); }
  }
  if (wants("켜고")) {
    // 진짜로 쓰는 설정 그대로(allowLocal 없이). 막힌 주소를 잇달아 연 뒤에도 죽지 않는가.
    const at = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-smoke-many-"))), one = new OwnBrowser({ home: at, explicit: real.install.current()!.bin, install: { created: () => {} } }); let bad = 0; const took: number[] = [];
    try { for (let i = 0; i < 20; i++) { const t = Date.now(); try { const tabs = [await one.openTeam("a"), await one.openTeam("b")]; took.push(Date.now() - t);
      for (const url of ["http://127.0.0.1:1/", "file:///etc/hosts", "http://localhost/", "http://[::1]/"]) if (await tabs[0]!.navigate(url, 5_000) !== "failed") bad++;
      if (!(await Promise.all(tabs.map(x => x.shot()))).every(x => x)) bad++; } catch (error) { bad++; console.log("  ", i, (error as Error).message); } await (one as unknown as { stop(): Promise<void> }).stop(); }
      check(`켜고 끄기 20번(첫 탭 둘까지 ${Math.min(...took)}~${Math.max(...took)}ms)`, bad === 0, bad); check("켜고 끄기: 남은 프로세스 없음", (await ownBrowsers(systemProcesses, [real.install.current()!.root], join(at, "browser/profile"))).length === 0); } finally { await one.close(); rmSync(at, { recursive: true, force: true }); }
  }
  if (wants("견주기")) {
    // 위의 '없다'가 정말 찾는 눈인지: 설정과 청소 없이 켜면 같은 값이 나와야 한다.
    const at = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-smoke-bare-"))), args = launchArgs({ profile: at, mode: "headless", version: "0", allowLocal: true }).filter(a => !a.startsWith("--disk-cache-dir"));
    mode = "get"; sid = "";
    const child = Bun.spawn(launchCommand(real.install.current()!.bin, args), { cwd: at, env: launchEnv(), stdin: "pipe", stdout: "pipe", stderr: "ignore" }), cdp = new CdpPipe({ readable: child.stdout as unknown as AsyncIterable<Uint8Array>, write: async b => { child.stdin.write(b); await child.stdin.flush(); } }, { event: () => {}, gone: () => {} });
    try { const { targetId } = await cdp.send("Target.createTarget", { url: `${base}/login?userId=${ID}&userPw=${encodeURIComponent(RIGHT)}` }); await Bun.sleep(1_500); await cdp.send("Target.closeTarget", { targetId }); await cdp.send("Browser.close", {}, undefined, { soft: true }).catch(() => undefined); await Promise.race([child.exited, Bun.sleep(5_000)]); check("견주기: 설정 없이 켜면 같은 찾기가 값을 찾아낸다", traces(at, [RIGHT, ID]).length > 0, traces(at, [RIGHT, ID])); } finally { child.kill("SIGKILL"); await child.exited; rmSync(at, { recursive: true, force: true }); }
  }
  if (wants("서버가 죽")) {
    // 서버가 갑자기 죽으면(SIGKILL) 관이 끊겨 브라우저가 스스로 끝난다.
    const at = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-smoke-kill-"))), child = Bun.spawn([process.execPath, "-e", `const { OwnBrowser } = await import(${JSON.stringify(join(import.meta.dir, "../server/site-browser/browser.ts"))}); const b = new OwnBrowser({ home: ${JSON.stringify(at)}, explicit: ${JSON.stringify(real.install.current()!.bin)}, install: { created: () => {} } }); await b.openTeam("a"); console.log("켜짐"); await Bun.sleep(60000);`], { stdout: "pipe", stderr: "ignore" });
    try { for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) if (new TextDecoder().decode(chunk).includes("켜짐")) break; const own = () => ownBrowsers(systemProcesses, [real.install.current()!.root], join(at, "browser/profile")), before = (await own()).length; child.kill("SIGKILL"); const t = Date.now(); while ((await own()).length && Date.now() - t < 5_000) await Bun.sleep(50); check(`서버가 죽으면 브라우저도 끝난다(${before}개, ${Date.now() - t}ms)`, before > 0 && (await own()).length === 0, (await own()).length); } finally { child.kill("SIGKILL"); rmSync(at, { recursive: true, force: true }); }
  }
  if (flag("--show")) {
    mode = "plain"; const c = await card(), quick = await logins.show(c.id); check("Mac 에서 직접: 창으로 다시 띄운다", quick.phase === "ready" && real.windowed && real.enterTeam() === null, quick);
    await Bun.sleep(1_000); await logins.check(c.id, false); const s = await settle(c.id); check("Mac 에서 직접: 로그인하지 않고 누르면 되지 않았다고 한다", s.phase !== "done" && !real.windowed, s); await drop(c.id);
  }
} catch (error) { failed++; console.log("실패", error); } finally { await logins.close(); await real.close(); const rest = await left(); check("우리가 띄운 브라우저가 하나도 남지 않았다", rest === 0, rest); rmSync(home, { recursive: true, force: true }); server.stop(true); inner.stop(true); store.db.close(); rmSync(dir, { recursive: true, force: true }); }
console.log(`${failed ? `실패 ${failed}건` : "모두 통과"} (${Date.now() - started}ms)`);
process.exit(failed ? 1 : 0);
