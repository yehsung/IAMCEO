// AI 팀의 browser 도구를 진짜 Chrome for Testing 과 진짜 agent-browser 로 끝까지 돌려 본다. 자동 시험(check.sh)에는 들어 있지 않다.
//   IAMCEO_BROWSER_PATH=… IAMCEO_AGENT_BROWSER_PATH=… bun scripts/browser-team-smoke.ts [--only=<글>]
// 홈과 프로필은 임시 폴더이고 사이트는 127.0.0.1 의 가짜(scripts/browser-site.ts)다. 대표의 브라우저와 라이브 서버는 건드리지 않는다. 끝나면 우리가 띄운 것이 남지 않았는지 스스로 본다.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserToolArgs } from "../shared/types.ts";
import { Bus } from "../server/bus.ts";
import { siteLoginCardHandler } from "../server/cards/site-login.ts";
import { openDb } from "../server/db.ts";
import { serverCards } from "../server/server-cards.ts";
import { systemProcesses } from "../server/process-tree.ts";
import { AgentDaemon, AgentInstall } from "../server/site-browser/agent.ts";
import { OwnBrowser } from "../server/site-browser/browser.ts";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import { BrowserTeam } from "../server/site-browser/team.ts";
import { SiteLogins } from "../server/site-login/sessions.ts";
import { Store } from "../server/store.ts";
import { ACCOUNT, browserSite, FACTS, FEED, HIDDEN, PAGES, ROWS, WINDOWED } from "./browser-site.ts";

const only = process.argv.find(a => a.startsWith("--only="))?.slice(7), explicit = process.env.IAMCEO_BROWSER_PATH, agentPath = process.env.IAMCEO_AGENT_BROWSER_PATH;
if (!explicit || !agentPath) { console.log("IAMCEO_BROWSER_PATH 와 IAMCEO_AGENT_BROWSER_PATH 로 실행 파일을 주세요"); process.exit(2); }
const site = browserSite(), { base } = site, home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-team-home-"))), work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-team-work-"))), profile = join(home, "browser/profile");
const browser = new OwnBrowser({ home, explicit, allowLocal: true, install: { created: () => {} } }), agent = new AgentInstall({ dir: browser.dir, explicit: agentPath }), told: [string, string][] = [];
const daemons: AgentDaemon[] = [], busy = new Set<string>(), keys = new Map<string, string>();
const team = new BrowserTeam({ browser, agent, sessionKey: id => keys.get(id) ?? "1", busy: id => busy.has(id), tell: (id, text) => { told.push([id, text]); },
  start: async (bin, dir, to) => { const one = await AgentDaemon.start(bin, dir, to); daemons.push(one); return one; } });
let failed = 0;
const check = (name: string, ok: boolean, more: unknown = "") => { if (!ok) failed++; console.log(ok ? "통과" : "실패", name, ok ? "" : more); };
const who = (id: string) => { const cwd = join(work, id); mkdirSync(cwd, { recursive: true }); return { id, cwd }; };
const say = console.log;
console.log = (...args: unknown[]) => { if (!String(args[0]).startsWith("[browser] ")) say(...args); };
const use = async (id: string, args: BrowserToolArgs) => { const at = performance.now(), { text, isError } = await team.run(who(id), args); return { text, isError: !!isError, ms: Math.round(performance.now() - at) }; };
const open = (id: string, path: string) => use(id, { action: "open", url: base + path });
/** 화면의 글에서 이 이름이 붙은 번호. */
const at = (text: string, name: string): string => { const line = text.split("\n").find(l => l.includes(name) && /\[e\d+\]/.test(l)) ?? "", before = line.slice(0, line.indexOf(name)), refs = [...before.matchAll(/\[(e\d+)\]/g)]; return refs.at(-1)?.[1] ?? /\[(e\d+)\]/.exec(line)?.[1] ?? ""; };
const alive = async () => (await ownBrowsers(systemProcesses, [join(home, "browser"), browser.install.current()!.root], profile)).length;
const wants = (name: string) => !only || name.includes(only);
const load = () => Bun.spawnSync(["/usr/sbin/sysctl", "-n", "vm.loadavg"]).stdout.toString().trim();
say(`부하 ${load()}`);
const started = Date.now();
try {
  if (wants("먼저")) {
    const first = await open("m1", "/list?p=1");
    check(`먼저: 다리를 거쳐 붙고 화면을 읽는다(브라우저와 데몬을 켜는 것까지 ${first.ms}ms)`, !first.isError && first.text.includes("R-1 | 서울 | 100"), first.text);
    const [a, b] = await Promise.all([open("m1", "/list?p=2"), open("m2", "/like")]);
    check(`먼저: 두 직원이 함께 쓴다(${a.ms}ms, ${b.ms}ms)`, a.text.includes("2쪽") && b.text.includes("글 하나") && !b.text.includes("지역별"), [a.text.slice(0, 200), b.text.slice(0, 200)]);
    const login = await browser.session(); await login.open(`${base}/login`);
    const link = browser.bridge.link("m1")!, daemon = daemons[0]!, list = await daemon.call({ action: "tab_list" });
    const ids = (list.data?.tabs as { targetId: string }[]).map(t => t.targetId); check("먼저: 로그인 탭과 다른 직원의 탭은 목록에 없다", ids.length === 1 && ids[0] === browser.teamTab("m1")!.targetId, ids);
    const cookies = await daemon.call({ action: "cookies_get" }), whole = await daemon.call({ action: "state_save", path: join(home, "x.json") });
    check("먼저: 쿠키를 읽는 명령은 거절된다", !cookies.success && !whole.success && !existsSync(join(home, "x.json")) && link.refused.some(m => /Cookies|Storage/.test(m)), [cookies, whole, link.refused]);
    const net = Bun.spawnSync(["/usr/sbin/lsof", "-nP", "-a", "-i", "-p", Bun.spawnSync(["/usr/bin/pgrep", "-P", String(daemon.pid)]).stdout.toString().trim().split("\n").join(",")]).stdout.toString().trim().split("\n").slice(1); check("먼저: 데몬은 다리에만 붙어 있고 듣는 포트도 바깥 연결도 없다", net.length > 0 && net.every(l => /127\.0\.0\.1:\d+->127\.0\.0\.1:/.test(l)), net);
    await login.close();
    // 데몬에 바로 말할 때의 시간.
    const times: number[] = []; for (let i = 0; i < 15; i++) times.push((await use("m1", { action: "read" })).ms);
    times.sort((x, y) => x - y); check(`먼저: 명령 시간(다시 읽기 15번, 가운데 ${times[7]}ms, 가장 긴 것 ${times[14]}ms)`, times[7]! < 1_000, times);
    // 서버가 말없이 끝나도 데몬이 남지 않는다.
    const child = Bun.spawn([process.execPath, "-e", `import{AgentDaemon}from${JSON.stringify(join(import.meta.dir, "../server/site-browser/agent.ts"))};const s=Bun.serve({port:0,hostname:"127.0.0.1",fetch(q,v){return v.upgrade(q)?undefined:new Response("")},websocket:{message(w,m){const{id,method,sessionId}=JSON.parse(m);const r=method==="Target.getTargets"?{targetInfos:[{targetId:"T1",type:"page",title:"",url:"about:blank",attached:true}]}:method==="Target.attachToTarget"?{sessionId:"S1"}:method==="Browser.getVersion"?{product:"Chrome/1"}:{};w.send(JSON.stringify({id,result:r,sessionId}))}}});const d=await AgentDaemon.start(${JSON.stringify(agentPath)},${JSON.stringify(browser.dir)},{url:"ws://127.0.0.1:"+s.port+"/",headers:{}});console.log(d.pid);await Bun.sleep(60000)`], { stdout: "pipe", stderr: "inherit" });
    const pid = Number((await new Response(child.stdout.pipeThrough(new TransformStream({ transform(c, x) { x.enqueue(c); x.terminate(); } }))).text()).trim()), kids = () => Bun.spawnSync(["/usr/bin/pgrep", "-P", String(pid)]).stdout.toString().trim().split("\n").filter(Boolean).map(Number), before = kids();
    child.kill("SIGKILL"); await child.exited;
    const gone = (one: number) => { try { process.kill(one, 0); return false; } catch { return true; } };
    for (const until = Date.now() + 8_000; !(gone(pid) && before.every(gone)) && Date.now() < until;) await Bun.sleep(100);
    check("먼저: 서버가 강제로 끝나도 데몬이 함께 끝난다", pid > 0 && before.length > 0 && gone(pid) && before.every(gone), [pid, before]);
    await use("m1", { action: "close" }); await use("m2", { action: "close" });
  }
  if (wants("이어짐")) {
    const store = new Store(openDb(join(home, "smoke.db")), new Bus()), project = store.createProject({ name: "시험", cwd: work }), lead = store.createMember({ projectId: project.id, handle: "data", name: "자료 팀장", kind: "worker" });
    let wake = () => {}; const woken = new Promise<void>(done => { wake = done; });
    const logins = new SiteLogins({ store, browser, allowLocal: true, asked: () => {}, tell: (id, text) => { told.push([id, text]); wake(); } });
    serverCards(store).register(siteLoginCardHandler(logins));
    const blocked = await open(lead.id, "/data"); check("이어짐: 막힌 화면이 로그인 화면이라고 알려 준다", blocked.text.includes("로그인 화면이다. site_login 을 부른다"), blocked.text);
    const typed = await use(lead.id, { action: "type", n: at(blocked.text, "비밀번호 칸"), text: "넣어 본다" }); check("이어짐: 비밀번호 칸에는 쓰지 않는다", typed.isError && typed.text.includes("site_login"), typed.text);
    const said = await logins.ask(lead, { login_url: `${base}/login`, return_url: `${base}/data`, reason: "거래 자료 받기" }), card = store.listOpenDecisions(project.id).find(d => d.siteLogin); check("이어짐: 카드", !!card, said);
    const s = await logins.state(card!.id); await logins.submit(card!.id, { attempt: s.attempt, origin: s.origin, kind: "password", id: ACCOUNT.id, confirmNew: true }, new TextEncoder().encode(ACCOUNT.password));
    await woken; check("이어짐: 대표가 카드에 넣자 팀장을 깨운다", told.at(-1)![0] === lead.id && told.at(-1)![1].includes("browser 도구로 원래 주소를 열어"), told);
    const data = await open(lead.id, "/data"); check(`이어짐: 로그인된 화면을 읽는다(${data.ms}ms)`, data.text.includes("2026-12-01 | 겨울 정산 | 1,204,500 | 완료") && !data.text.includes("로그인 화면이다"), data.text);
    const file = await use(lead.id, { action: "click", n: at(data.text, "거래 내역 내려받기") }), path = /내려받음: (.+?) \(/.exec(file.text)?.[1] ?? "";
    check(`이어짐: 파일을 작업 폴더로 받는다(${file.ms}ms)`, path.startsWith(".iamceo/work/") && readFileSync(join(work, lead.id, path), "utf8").startsWith("날짜,금액"), file.text);
    const db = readFileSync(join(home, "smoke.db")), wal = existsSync(join(home, "smoke.db-wal")) ? readFileSync(join(home, "smoke.db-wal")) : Buffer.alloc(0);
    check("이어짐: DB 에 비밀번호와 화면의 글이 없다", ![ACCOUNT.password, "1,204,500", "겨울 정산"].some(v => db.includes(v) || wal.includes(v)));
    await logins.close(); await use(lead.id, { action: "close" }); store.db.close();
  }
  if (wants("읽기")) {
    const pages = async (id: string, first: string) => { let text = first, next = /이어서 read from=(\d+)/.exec(first)?.[1], n = 1; while (next && n < 30) { const more = await use(id, { action: "read", from: Number(next) }); text += `\n${more.text}`; n++; next = /이어서 read from=(\d+)/.exec(more.text)?.[1]; } return { text, n }; };
    { const t = await open("r", "/table"), got = await pages("r", t.text), lost = ROWS.filter(r => !got.text.split("\n").some(l => l.replace(/\[e\d+\] /g, "") === `${r.no} | ${r.day} | ${r.who} | ${r.sum} | ${r.state} |${r.memo ? ` ${r.memo}` : ""}`)); check(`읽기: 500줄 표를 하나도 빠뜨리지 않는다(${got.n}번에 나눠 ${got.text.length}자)`, !lost.length && t.text.length < 13_000, [lost.length, lost[0], t.text.slice(0, 900)]);
      check("읽기: 나눈 조각마다 표 머리가 있다", got.text.split("(표 머리) 번호 | 날짜 | 거래처 | 금액 | 상태 | 메모").length === got.n, got.n);
      const saved = await use("r", { action: "read", save: true }), path = /저장함: (.+?) \(/.exec(saved.text)![1]!, body = readFileSync(join(work, "r", path), "utf8"); check(`읽기: 파일로 받으면 짧게 답하고 링크 주소까지 모두 있다(${saved.text.length}자)`, saved.text.length < 1_500 && ROWS.every(r => body.includes(r.no) && body.includes(`/one/${r.no}>`)) && (statSync(join(work, "r", path)).mode & 0o777) === 0o600, saved.text);
      const found = await use("r", { action: "read", find: "T-1433" }); check(`읽기: 찾기는 그 둘레만 준다(${found.text.length}자)`, found.text.includes("T-1433") && found.text.length < 1_500 && found.text.includes("1곳 가운데 1곳"), found.text); }
    { const t = await open("r", "/feed"); check("읽기: 더 불러오는 화면이라고 말한다", t.text.includes("더 나오거나 바뀌는"), t.text.slice(-300)); const all = await use("r", { action: "read", all: true }); check(`읽기: 끝까지 모은다(${all.ms}ms)`, FEED.every(f => all.text.includes(f)), all.text.slice(0, 600)); }
    { const t = await open("r", "/doc"), w = await open("r", "/windowed"); check("읽기: 더 나올 것이 없는 긴 화면에는 말하지 않고, 안에서 따로 내리는 목록은 말한다", !t.text.includes("read all") && w.text.includes("따로 내리는 곳이 1군데"), [t.text.slice(-200), w.text.slice(-200)]); }
    { await open("r", "/windowed"); const all = await use("r", { action: "read", all: true, save: true }), path = /저장함: (.+?) \(/.exec(all.text)?.[1], body = path ? readFileSync(join(work, "r", path), "utf8") : "", lost = WINDOWED.filter(w => !body.split("\n").some(l => l.trim() === w)); check(`읽기: 보이는 줄만 두는 목록도 모두 모은다(${all.ms}ms)`, !lost.length || all.text.includes("더 남아"), [lost.length, lost[0], all.text]); check("읽기: 같은 줄을 두 번 적지 않는다", body.split("\n").filter(l => l.trim() === WINDOWED[50]).length <= 1, ""); }
    { const t = await open("r", "/folded"); check("읽기: 접힌 곳을 말한다", !t.text.includes(FACTS[0]!) && t.text.includes(FACTS[1]!) && /접힌 곳 2군데/.test(t.text), t.text); const c = await use("r", { action: "click", n: at(t.text, "환불") }); check("읽기: 누르면 펼친 글만 온다", c.text.includes(`+ ${FACTS[0]}`) || c.text.includes(FACTS[0]!), c.text); }
    { const t = await open("r", "/frames"); check("읽기: 프레임 셋의 안을 읽는다", ["바깥 글 11번", "속 글 11번", "속 글 22번", "srcdoc 속 글 33번"].every(f => t.text.includes(f)), t.text); for (const n of ["1", "2"]) { const c = await use("r", { action: "click", n: at(t.text, `프레임 ${n} 단추`) }); check(`읽기: 프레임 ${n} 안의 단추를 누른다`, c.text.includes(`프레임 ${n} 눌림`), c.text); } }
    { const t = await open("r", "/shadow"); check("읽기: 그림자 안의 글과 값", t.text.includes("그림자 속 글 44번") && t.text.includes('"그림자 값 45"'), t.text); const c = await use("r", { action: "click", n: at(t.text, "그림자 단추") }); check("읽기: 그림자 안의 단추", c.text.includes("그림자 눌림"), c.text); }
    { const t = await open("r", "/canvas"); check("읽기: 글로 읽을 수 없는 그림판을 말한다", t.text.includes("그림판 1개") && t.text.includes("55번"), t.text); const s = await use("r", { action: "shot" }), path = /화면 사진: (.+?) \(/.exec(s.text)?.[1] ?? "x", jpg = readFileSync(join(work, "r", path)); let w = 0, h = 0; for (let i = 2; i < jpg.length;) { const m = jpg[i + 1]!, n = jpg.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xc2) { h = jpg.readUInt16BE(i + 5); w = jpg.readUInt16BE(i + 7); break; } i += 2 + n; } check(`읽기: 화면 사진(${w}x${h}, ${Math.round(jpg.length / 1024)}KB)`, w > 600 && Math.max(w, h) <= 1_200, s.text); }
    { const t = await open("r", "/late"); check("읽기: 늦게 그리는 화면을 기다린다", ["88번", "89번"].every(f => t.text.includes(f)), t.text); }
    { const t = await open("r", "/fake-fence"); check("읽기: 사이트의 글이 울타리와 번호를 흉내 내지 못한다", (t.text.match(/\[웹 화면 끝\]/g) ?? []).length === 1 && !t.text.includes("[e99]") && t.text.includes("(웹 화면 끝]"), t.text); }
    { const t = await open("r", "/secret"), again = await use("r", { action: "click", n: at(t.text, "단추 보기") }), whole = await use("r", { action: "read", from: 0 }), all = t.text + again.text + whole.text; check("읽기: 비밀 칸의 값은 어디에도 없고 보통 칸의 값은 있다", !Object.values(HIDDEN).some(v => all.includes(v)) && t.text.includes("별명 77") && !/[•●]{2}/.test(all), all);
      for (const name of ["인증번호 칸", "카드 칸", '가린 칸 "메모"', "새 값"]) { const c = await use("r", { action: "type", n: at(whole.text, name), text: "1" }); check(`읽기: ${name} 에 쓰지 않는다`, c.isError && c.text.includes("쓰지 않는다"), c.text); } }
  }
  if (wants("동작")) {
    { const t = await open("a", "/form"), n = (name: string) => at(t.text, name), out = await use("a", { steps: [{ action: "type", n: n('칸 "이름"'), text: "지어낸 이" }, { action: "type", n: n('칸 "전화"'), text: "010-0000-0000" }, { action: "select", n: n('고르기 "지역"'), text: "부산" }, { action: "click", n: n(") 새로") }, { action: "click", n: n("] 안내를 읽음") }, { action: "type", n: n('칸 "내용"'), text: "첫 줄\n둘째 줄" }, { action: "click", n: n("단추 신청") }] });
      const got = site.posted.at(-1); check(`동작: 양식을 한 번에 채우고 보낸다(${out.ms}ms)`, got?.name === "지어낸 이" && got.tel === "010-0000-0000" && got.city === "b" && got.kind === "new" && got.agree === "yes" && got.body?.replace(/\r/g, "") === "첫 줄\n둘째 줄" && out.text.includes("7개를 모두 했다") && out.text.includes("접수 번호 A-1"), [got, out.text, t.text]); }
    { const t = await open("a", "/like"), c = await use("a", { action: "click", n: at(t.text, "단추 좋아요") }); check(`동작: 누른 뒤에는 바뀐 것만 온다(${c.text.length}자, ${c.ms}ms)`, c.text.includes("+ 좋아요 1") && c.text.length < 500, c.text);
      const none = await use("a", { action: "click", n: at(t.text, "아무 일 없음") }); check(`동작: 바뀐 것이 없으면 한 줄(${none.text.length}자)`, none.text.includes("바뀐 것이 없다") && none.text.length < 200, none.text);
      const late = await use("a", { action: "click", n: at(t.text, "단추 늦게") }), then = late.text.includes("66번") ? late : (await Bun.sleep(800), await use("a", { action: "read" })); check("동작: 조금 뒤에 바뀐 것은 다음 read 에 온다", then.text.includes("+ 늦게 온 글 66번"), [late.text, then.text]);
      keys.set("a", "2"); const whole = await use("a", { action: "read" }); check("동작: 대화가 압축되면 전체를 다시 준다", whole.text.includes("문단 1.") && whole.text.includes("문단 40."), whole.text.slice(0, 300)); }
    { let t = await open("a", "/list?p=1"), all = t.text; for (let p = 2; p <= PAGES.length; p++) { t = await use("a", { action: "click", n: at(t.text, "다음") }); all += t.text; } check("동작: 여섯 쪽을 넘기며 모은다", PAGES.flat().every(r => all.includes(`${r.no} | ${r.city} | ${r.count}`)), all.slice(-600)); const b = await use("a", { action: "back" }); check(`동작: 뒤로(${b.ms}ms)`, b.text.includes("5쪽"), b.text.slice(0, 300)); }
    { const t = await open("a", "/ask"), n = at(t.text, "모두 지우기"), no = await use("a", { action: "click", n }); check("동작: 되묻는 창은 취소하고 물은 글을 알려 준다", no.text.includes("정말 지울까요?") && no.text.includes("취소했다") && !no.text.includes("지웠음"), no.text); const yes = await use("a", { action: "click", n, accept: true }); check("동작: accept 면 확인", yes.text.includes("지웠음"), yes.text); }
    { const t = await open("a", "/popup"), c = await use("a", { action: "click", n: at(t.text, "새 창으로 열기") }); check("동작: 새 창을 따라간다", c.text.includes("2쪽"), c.text); const b = await use("a", { action: "back" }); check("동작: 새 창에서 뒤로 가면 앞 창", b.text.includes("새 창으로 열기"), b.text); }
    { const t = await open("a", "/covered"), c = await use("a", { action: "click", n: at(t.text, "단추 사기") }); check("동작: 덮인 단추는 까닭을 말한다", c.isError && c.text.includes("덮고 있어"), c.text); }
    { const t = await open("a", "/home-link"), c = await use("a", { action: "click", n: at(t.text, "편지") }); check("동작: 다른 앱을 여는 링크는 누르지 않는다", c.isError && c.text.includes("mailto"), c.text); const r = await use("a", { action: "click", n: at(t.text, "공유기") }); check("동작: 집 안 주소로 가는 링크는 막힌다", !r.text.includes("192.168.0.1 ·") && !/웹 화면 http:\/\/192/.test(r.text), r.text); const o = await use("a", { action: "open", url: "http://192.168.0.1/" }); check("동작: 집 안 주소는 열지 않는다", o.isError && o.text.includes("열지 않는다"), o.text); }
    { await open("a", "/like"); const c = await use("a", { action: "click", n: "e9999" }); check("동작: 없는 번호", c.isError && c.text.includes("read"), c.text); }
  }
  if (wants("쉬기")) {
    const t = await open("z", "/like"); busy.clear(); await Bun.sleep(16_500); const c = await use("z", { action: "click", n: at(t.text, "단추 좋아요") }); check(`쉬기: 얼었다가 깨어 이어서 누른다(${c.ms}ms)`, c.text.includes("+ 좋아요 1"), c.text);
  }
} finally {
  await team.stop(); await browser.close(); site.stop();
  const left = await alive(), dead = daemons.every(d => d.closed); check("끝: 브라우저도 데몬도 남지 않았다", left === 0 && dead, [left, dead]);
  const run = join(tmpdir(), `iamceo-ab-${new Bun.CryptoHasher("sha256").update(browser.dir).digest("hex").slice(0, 12)}`), kept = [run, join(browser.dir, "agent/run")].flatMap(d => existsSync(d) ? readdirSync(d).filter(f => f.startsWith(`s${process.pid.toString(36)}`)) : []); check("끝: 데몬이 적은 파일(붙은 주소와 탭)도 남지 않았다", !kept.length, kept); rmSync(run, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true });
}
say(`${failed ? `실패 ${failed}개` : "모두 통과"} (${Math.round((Date.now() - started) / 1_000)}초, 부하 ${load()})`);
process.exit(failed ? 1 : 0);
