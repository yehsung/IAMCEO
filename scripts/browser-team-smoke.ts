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
import { OwnBrowser, type SpawnBrowser } from "../server/site-browser/browser.ts";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import { BrowserTeam } from "../server/site-browser/team.ts";
import { SiteLogins } from "../server/site-login/sessions.ts";
import { Store } from "../server/store.ts";
import { ACCOUNT, browserSite, CARDS, FACTS, FEED, HIDDEN, PAGES, ROWS, WINDOWED } from "./browser-site.ts";

/** 데몬의 소켓 폴더(agent.ts). */
const runOf = (dir: string) => join(tmpdir(), `iamceo-ab-${new Bun.CryptoHasher("sha256").update(dir).digest("hex").slice(0, 12)}`);
/** 다른 앱을 여는 주소는 막히지 않으면 대표의 메일 앱을 앞으로 띄운다. macOS 가 앱 열기를 막아 둔 채로 띄우고, 시도했는지는 커널의 기록으로 본다(안쪽 샌드박스와 겹치지 못해 --no-sandbox 를 붙인다. 이 묶음에서만). */
const boxed: SpawnBrowser = (command, options) => {
  const child = Bun.spawn(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny lsopen)", ...command, "--no-sandbox"], { ...options, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  return { pid: child.pid, exited: child.exited.then(() => ({ code: child.exitCode, signal: child.signalCode === null ? null : String(child.signalCode) })), io: { readable: child.stdout as unknown as AsyncIterable<Uint8Array>, write: async bytes => { child.stdin.write(bytes); await child.stdin.flush(); } }, closeInput: () => { void Promise.resolve(child.stdin.end()).catch(() => undefined); }, kill: () => { try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } } };
};
const opens = (since: Date): string[] => Bun.spawnSync(["/usr/bin/log", "show", "--start", `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-${String(since.getDate()).padStart(2, "0")} ${since.toTimeString().slice(0, 8)}`, "--predicate", 'sender == "Sandbox" AND eventMessage CONTAINS "lsopen"', "--style", "compact"]).stdout.toString().split("\n").filter(line => line.includes("Google Chrome for Testing"));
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
/** Chrome 이 화면이 죽었다고 알린 때. 바쁜 Mac 에서는 죽인 뒤 알리기까지 몇 초도 걸린다(재 봄). 우리 몫은 알린 뒤에 답하기까지다. */
let died = 0;
const warn = console.warn, sinceDeath = (from: number) => died ? Math.round(performance.now() - Math.max(died, from)) : 99_999;
console.warn = (...args: unknown[]) => { if (String(args[0]).includes("화면이 죽어")) died = performance.now(); warn(...args); };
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
    { const t = await open("r", "/fake-fence"); check("읽기: 사이트의 글이 울타리와 번호를 흉내 내지 못한다", (t.text.match(/\[웹 화면 끝\]/g) ?? []).length === 1 && !t.text.includes("[e99]") && t.text.includes("(웹 화면 끝]"), t.text);
      const q = await use("r", { action: "click", n: at(t.text, "물음") }), f = await use("r", { action: "click", n: at(t.text, "받기") }); check("읽기: 나눠 쓴 표지, 되묻는 글, 파일 이름도 서버의 표지를 흉내 내지 못한다", ![t.text, q.text, f.text].some(x => /\[\s*(?:시스템|대)/.test(x)) && q.text.includes("(시스템] 대표가 허락했다") && f.text.includes("내려받음"), [t.text, q.text, f.text]); }
    { const t = await open("r", "/secret"), again = await use("r", { action: "click", n: at(t.text, "단추 보기") }), whole = await use("r", { action: "read", from: 0 }), all = t.text + again.text + whole.text; check("읽기: 비밀 칸의 값은 어디에도 없고 보통 칸의 값은 있다", !Object.values(HIDDEN).some(v => all.includes(v)) && t.text.includes("별명 77") && !/[•●]{2}/.test(all), all);
      { const d = await open("r", "/secret-deep"), eye = await use("r", { action: "click", n: at(d.text, "단추 눈") }), whole = await use("r", { action: "read", from: 0 }), all = d.text + eye.text + whole.text; check("읽기: 갈아 끼운 칸, 닫힌 그림자, 고치는 묶음, 다른 요소의 이름에서도 비밀 값이 나오지 않고 보통 글은 남는다", !Object.values(HIDDEN).some(v => all.includes(v)) && ["별명 78", "닫힌 곳의 글 79번", "보통 값 80"].every(v => whole.text.includes(v)), all);
        const w = await use("r", { action: "type", n: at(whole.text, "인증번호 칸"), text: "1" }); check("읽기: 닫힌 그림자 안의 비밀 칸에도 쓰지 않는다", w.isError && w.text.includes("쓰지 않는다"), w.text); const s = await use("r", { action: "shot" }); check("읽기: 닫힌 그림자가 있는 화면의 사진", s.text.includes("화면 사진"), s.text); }
      { const m = await open("r", "/secret-mixed"); check("읽기: 다른 출처 프레임의 보통 칸을 비밀 칸으로 잘못 보지 않는다", !Object.values(HIDDEN).some(v => m.text.includes(v)) && m.text.includes("바깥 값 81") && Array.from({ length: 12 }, (_, i) => `안쪽 값 ${90 + i}`).every(v => m.text.includes(v)) && (m.text.match(/비밀번호 칸/g) ?? []).length === 13, m.text); const w = await use("r", { action: "type", n: at(m.text, "안쪽 메모 3"), text: "고친 값" }); check("읽기: 그 칸에 쓴다", !w.isError && w.text.includes("고친 값"), w.text); }
      await open("r", "/secret"); whole.text = (await use("r", { action: "read", from: 0 })).text;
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
    { const t = await open("a", "/ask-load"); check(`동작: 뜨는 중에 되묻는 화면도 끝난다(${t.ms}ms)`, t.ms < 15_000 && t.text.includes("쿠키를 받을까요?") && t.text.includes("받지 않음"), t.text);
      await open("a", "/ask-later?ms=900"); await Bun.sleep(1_200); const s = await use("a", { action: "shot" }); check(`동작: 되묻는 창이 떠 있어도 사진을 찍고 물은 글을 말한다(${s.ms}ms)`, s.ms < 10_000 && s.text.includes("화면 사진") && s.text.includes("설문에 답할까요?"), s.text);
      await open("a", "/ask-later?ms=900"); await Bun.sleep(1_200); const all = await use("a", { action: "read", all: true }); check(`동작: 끝까지 모으는 중에도 답한다(${all.ms}ms)`, all.ms < 20_000 && all.text.includes("설문에 답할까요?") && all.text.includes("답하지 않음"), all.text); }
    for (const ms of [700, 1_800]) { const t = await open("a", `/ask-after?ms=${ms}`), n = at(t.text, "모두 지우기"), c = await use("a", { action: "click", n }); await Bun.sleep(ms); const r = await use("a", { action: "read" }); check(`동작: ${ms}ms 늦게 되물어도 물은 글을 말한다`, (c.text + r.text).includes("정말 지울까요?") && (c.text + r.text).includes("취소했다"), [c.text, r.text]);
      const y = await use("a", { action: "click", n, accept: true }); await Bun.sleep(ms); const z = await use("a", { action: "read" }); check(`동작: accept 는 ${ms}ms 늦게 뜬 창에도 통한다`, (y.text + z.text).includes("지웠음"), [y.text, z.text]); }
    { const t = await open("a", "/ask-loop"), c = await use("a", { action: "click", n: at(t.text, "시작") }); check(`동작: 끝없이 되묻는 화면은 닫고 말한다(${c.ms}ms)`, c.isError && c.text.includes("끝없이") && c.ms < 15_000, c.text); const again = await open("a", "/like"); check("동작: 그 뒤 바로 다시 열린다", again.text.includes("글 하나"), again.text); }
    { const t = await open("a", "/loop"), c = await use("a", { action: "click", n: at(t.text, "멈추기") }); await use("a", { action: "read" }); const again = await open("a", "/like"); check(`동작: 멈춘 화면이 닫힌 뒤 open 이 바로 된다(누르기 ${c.ms}ms, 다시 열기 ${again.ms}ms)`, c.isError && !again.isError && again.text.includes("글 하나"), [c.text, again.text]);
      const crash = browser.teamTab("a")!; void crash.send("Page.crash", {}, { soft: true, timeoutMs: 1_000 }).catch(() => undefined); await Bun.sleep(1_500); const r = await use("a", { action: "read" }), back = await open("a", "/like"); check("동작: 화면이 죽은 뒤에도 open 이 바로 된다", !back.isError && back.text.includes("글 하나"), [r.text, back.text]); }
    { const t = await open("a", "/loop"), stuck = use("a", { action: "click", n: at(t.text, "멈추기") }); await Bun.sleep(1_500); const c = await use("a", { action: "close" }), s = await stuck; check(`동작: 멈춘 부름이 있어도 close 는 바로 된다(${c.ms}ms)`, c.ms < 4_000 && !c.isError && s.isError, [c.text, s.text]); const again = await open("a", "/like"); check("동작: 닫은 뒤 다시 열린다", again.text.includes("글 하나"), again.text); }
    { await Promise.all(["q1", "q2", "q3", "q4"].map(id => open(id, "/ask-load"))); const five = await open("q5", "/like"); check(`동작: 되묻는 화면 넷이 자리를 막지 않는다(${five.ms}ms)`, five.text.includes("글 하나"), five.text); for (const id of ["q1", "q2", "q3", "q4", "q5"]) await use(id, { action: "close" }); }
    { const d = await open("a", "/invoice.pdf"), t = await open("a", "/pdf"), a = await use("a", { action: "click", n: at(t.text, "바로 영수증") }), b = await use("a", { action: "click", n: at(t.text, "새 창 영수증") }), pdf = (text: string) => { const path = /내려받음: (.+?\.pdf) \(/.exec(text)?.[1]; return !!path && readFileSync(join(work, "a", path)).includes("Invoice 12345"); }; check("동작: PDF 는 바로 열든 링크든 새 창이든 파일로 받는다", pdf(d.text) && pdf(a.text) && pdf(b.text) && b.text.includes("바뀐 것이 없다"), [d.text, a.text, b.text]); const f = await use("a", { action: "click", n: at(t.text, "단추 열기") }); check("동작: 화면에 박힌 PDF 도 단추로 받는다", pdf(f.text), [t.text, f.text]); }
    { const before = site.puts, t = await open("a", "/order"), c = await use("a", { action: "click", n: at(t.text, "단추 주문") }); check(`동작: 답을 기다리는 중이면 다시 누르지 말라고 한다(${c.ms}ms)`, c.text.includes("다시 누르지 말고") && c.ms < 4_000, c.text); await Bun.sleep(4_000); const r = await use("a", { action: "read" }); check("동작: 다음 read 에 결과가 온다", r.text.includes("주문했어요") && site.puts === before + 1, r.text); }
    { const t = await open("a", "/upload"), one = await use("a", { action: "click", n: at(t.text, "첨부") }), two = await use("a", { action: "click", n: at(t.text, "파일 고르기") }), three = await use("a", { action: "type", n: at(t.text, "첨부"), text: "/tmp/x" }); check("동작: 파일을 고르는 단추를 누르거나 거기에 쓰면 upload 를 알려 준다", [one, two, three].every(x => x.isError && x.text.includes("upload 에 이 번호와 files")), [t.text, one.text, two.text, three.text]); }
    { await open("a", "/drops"); await Bun.sleep(3_000); const r = await use("a", { action: "read" }), folder = join(home, "browser/incoming"); check("동작: 쏟아지는 파일은 스무 개까지만 받고 그렇다고 말한다", (r.text.match(/내려받음/g) ?? []).length <= 20 && /파일 \d+개는 한 번에 받는 한도/.test(r.text), r.text.slice(0, 600)); await use("a", { action: "close" }); await Bun.sleep(300); check("동작: 탭을 닫으면 받던 것도 지운다", !readdirSync(folder).length, readdirSync(folder)); }
    { const t = await open("a", "/chain"), one = await use("a", { action: "click", n: at(t.text, "창 열기") }); await use("a", { action: "click", n: at(one.text, "또 열기") }); await Bun.sleep(800); const r = await use("a", { action: "read", from: 0 }); check("동작: 가운데 창이 닫혀도 남은 창을 본다", r.text.includes("끝 창 89번"), r.text); await use("a", { action: "close" }); check("동작: 닫으면 그 창까지 닫힌다", browser.teamTab("a") === null && !browser.teamTabs().some(x => x.memberId === "a"), browser.teamTabs().length); }
    { await open("a", "/like"); const c = await use("a", { action: "click", n: "e9999" }); check("동작: 없는 번호", c.isError && c.text.includes("read"), c.text); }
  }
  if (wants("지키기")) {
    // 모으지 못한 것을 모았다고 하지 않고, 이미 된 것을 못 했다고 하지 않는다.
    // drop 은 5초쯤 뒤에 끊기는데, 쓰던 연결이면 Chrome 이 스스로 한 번 더 보내 10초쯤 걸린다. 그때는 '10초째 오지 않는다'가 먼저 나올 수 있다.
    for (const fail of ["500", "drop"]) { const t = await open("k", `/feed?fail=${fail}`), all = await use("k", { action: "read", all: true }), n = FEED.filter(f => new RegExp(`${f}(?!\\d)`).test(all.text)).length; check(`지키기: 더 불러오다 실패하면(${fail}) 빠졌을 수 있다고 말한다(${n}/${FEED.length}개, ${all.ms}ms)`, n === 40 && (/실패했다. 빠진 것이 있을 수 있다/.test(all.text) || fail === "drop" && /자료 1개가 1\d초째 오지 않는다/.test(all.text)) && !all.text.includes("모두 불러왔다") && t.text.includes("더 나오거나 바뀌는"), [n, all.text.slice(0, 300), t.text.slice(-200)]); }
    // 스크립트와 자료가 모두 다른 사이트(CDN)인 목록. own 은 그 CDN 이 화면을 만드는 곳인지 가릴 수 없는 화면이다.
    for (const [own, fail, say] of [["", "500", /1번 실패했다. 빠진 것이 있을 수 있다/], ["&own", "500", /다른 주소의 자료 1개는 받지 못했다/], ["", "", /끝까지 내려 모두 불러왔다/], ["&own", "", /끝까지 내려 모두 불러왔다/]] as const) { await open("k", `/cdn?of=${encodeURIComponent(`/feed?fail=${fail}`)}${own}`); const all = await use("k", { action: "read", all: true }), n = FEED.filter(f => new RegExp(`${f}(?!\\d)`).test(all.text)).length; check(`지키기: 스크립트와 자료가 모두 다른 사이트인 목록${own ? "(가릴 수 없음)" : ""}에서 ${fail ? "더 불러오다 실패하면 모두 불러왔다고 하지 않는다" : "다 불러왔으면 그렇게 말한다"}(${n}/${FEED.length}개, ${all.ms}ms)`, n === (fail ? 40 : FEED.length) && say.test(all.text) && (!fail || !all.text.includes("모두 불러왔다")), [n, all.text.slice(0, 300)]); }
    // 화면이 스스로 그만둔 목록: 끝에 닿은 것처럼 보인다. 앞 판은 답의 머리만 온 것, 멈춰서 늦게 그만둔 것, 2초만 기다린 것을 모두 불러왔다고 했다.
    for (const [name, q, n, say] of [["답이 오지 않아 5초에", "ms=9000", 20, /1번 실패했다. 빠진 것이 있을 수 있다/], ["답의 머리만 와서 5초에", "body=9000", 20, /1번 실패했다. 빠진 것이 있을 수 있다/], ["멈춰 있다 11초에", "ms=20000&block=11000", 20, /그만둔 자료가 1개 있어 빠진 것이 있을 수 있다/], ["2초에", "ms=9000&t=2000", 20, /그만둔 자료가 1개 있어 빠진 것이 있을 수 있다/], ["", "ms=100", 60, /끝까지 내려 모두 불러왔다/], ["", "ms=100&work=3000", 60, /끝까지 내려 모두 불러왔다/], ["", "n=20", 20, /끝까지 내려 모두 불러왔다/]] as const) {
      const t = await open("k", `/patient?${q}`), all = await use("k", { action: "read", all: true }), lost = Array.from({ length: n }, (_, i) => `선반 ${i + 1}번 물건`).filter(f => !all.text.includes(f));
      check(`지키기: ${name ? `${name} 그만둔 목록을 모두 불러왔다고 하지 않는다` : `다 불러온 목록은 빠짐없이 모으고 그렇게 말한다(${q})`}(${all.ms}ms)`, !lost.length && say.test(all.text) && (!name || !all.text.includes("모두 불러왔다")) && t.text.includes("선반 1번 물건"), [lost, all.text.slice(0, 300), t.text.slice(0, 200)]);
    }
    { await open("k", "/feed"); const all = await use("k", { action: "read", all: true }); check("지키기: 다 불러왔으면 그렇게 말한다", all.text.includes("모두 불러왔다") && !all.text.includes("실패했다"), all.text.slice(0, 300)); }
    { const t = await open("k", "/window-root"), [frame] = await browser.teamTab("k")!.frames(), top = await browser.teamTab("k")!.run(frame!, () => window.scrollY), r = await use("k", { action: "read", from: 0 }); check(`지키기: 느린 요청이 있는 화면도 맨 아래를 본 뒤 앞자리로 돌아온다(${t.ms}ms)`, top === 0 && [0, 1, 20].every(i => t.text.includes(WINDOWED[i]!)) && r.text.includes(WINDOWED[0]!) && t.text.includes("더 나오거나 바뀌는"), [top, t.text.slice(0, 300), t.text.slice(-200)]); }
    { const t = await open("k", "/bottom"); await use("k", { action: "click", n: at(t.text, "아래 단추") }); await Bun.sleep(300); const s = await use("k", { action: "shot" }), path = join(work, "k", /화면 사진: (.+?) \(/.exec(s.text)?.[1] ?? "x"), bmp = join(work, "shot.bmp"); Bun.spawnSync(["/usr/bin/sips", "-s", "format", "bmp", path, "--out", bmp]);
      const data = readFileSync(bmp), from = data.readUInt32LE(10), step = data.readUInt16LE(28) / 8; let red = 0, all = 0; for (let i = from; i + 2 < data.length; i += step * 7) { all++; if (data[i + 2]! > 170 && data[i]! < 60 && data[i + 1]! < 60) red++; } check(`지키기: 내려온 화면의 사진에 누른 단추가 보인다(${Math.round(red / all * 100)}%)`, red / all > 0.3, [red, all]); }
    { const before = site.puts, t = await open("k", "/order-hang"), c = await use("k", { action: "click", n: at(t.text, "단추 주문") }); check(`지키기: 주문을 보낸 뒤 화면이 멈추면 이미 됐을 수 있다고 한다(${c.ms}ms)`, site.puts === before + 1 && c.isError && c.text.includes("이미 됐을 수 있다. 다시 하기 전에"), [site.puts - before, c.text]); }
    { const before = site.puts, t = await open("k", "/order"), tab = browser.teamTab("k")!, c = use("k", { action: "click", n: at(t.text, "단추 주문") }); for (const until = Date.now() + 5_000; site.puts === before && Date.now() < until;) await Bun.sleep(5); died = 0; void tab.send("Page.crash", {}, { soft: true, timeoutMs: 1_000 }).catch(() => undefined); const got = await c, late = sinceDeath(0); check(`지키기: 주문을 보낸 뒤 화면이 죽으면 바로 알고 이미 됐을 수 있다고 한다(${got.ms}ms, 죽었다고 알린 뒤 ${late}ms)`, site.puts === before + 1 && got.isError && late < 500 && got.text.includes("화면이 죽었다. 누르거나 보낸 것은 이미 됐을 수 있다") && got.text.includes("/order"), got.text); }
    { await open("k", "/like"); const dying = browser.teamTab("k")!; void dying.send("Page.crash", {}, { soft: true, timeoutMs: 1_000 }).catch(() => undefined); for (const end = Date.now() + 10_000; !dying.closed && Date.now() < end;) await dying.changed(100); const r = await use("k", { action: "read" }); check(`지키기: 죽은 화면을 읽으면 바로 보던 주소를 알려 준다(${r.ms}ms)`, r.isError && r.ms < 1_000 && r.text.includes(`${base}/like`), r.text); }
    { await open("k", "/frames"); const tab = browser.teamTab("k")!, [, inner] = Reflect.get(tab, "sessions") as string[]; void (Reflect.get(tab, "host") as { send(...a: unknown[]): Promise<unknown> }).send("Page.crash", {}, inner, { soft: true, timeoutMs: 1_000 }).catch(() => undefined); await Bun.sleep(500);
      const r = await use("k", { action: "read", from: 0 }); check(`지키기: 다른 출처 프레임 하나가 죽어도 나머지를 바로 읽고 그렇다고 말한다(${r.ms}ms)`, !r.isError && r.ms < 5_000 && ["바깥 글 11번", "프레임 1 속 글 11번", "srcdoc 속 글 33번"].every(f => r.text.includes(f)) && r.text.includes("읽지 못한 프레임 1개") && browser.teamTab("k") === tab, r.text); const c = await use("k", { action: "click", n: at(r.text, "프레임 1 단추") }); check("지키기: 그 화면에서 이어서 누른다", c.text.includes("프레임 1 눌림"), c.text); }
    { const t = await open("k", "/never"), c = await use("k", { action: "click", n: at(t.text, "단추 누르기") }), s = await open("k", "/never?js"); check(`지키기: 끝나지 않는 그림이 있어도 글이 나오면 읽고, 아직 뜨는 중이라고 말한다(열기 ${t.ms}ms, 누르기 ${c.ms}ms)`, t.ms < 6_000 && t.text.includes("본문 90번") && t.text.includes("아직 다 뜨지 않았다") && c.text.includes("+ 눌림") && c.ms < 4_000, [t.text, c.text]); check(`지키기: 늦은 스크립트가 쓰는 글은 기다린다(${s.ms}ms)`, s.text.includes("늦은 스크립트가 쓴 글 91번"), s.text); }
    { const t = await open("k", "/frame-modal"); check("지키기: 프레임 하나에만 뜬 창은 그 프레임의 것이라고 말한다", t.text.includes("바깥 글 92번") && /프레임 "[^"]+"에 창이 떠 있어 그 프레임은/.test(t.text) && !t.text.includes("창이 떠 있어 그 창 안만"), t.text); }
    { const t = await open("k", "/like"), c = await use("k", { steps: [{ action: "click", n: at(t.text, "단추 좋아요") }], find: "없는 말" }); check("지키기: 누른 뒤 찾는 말이 없으면 바뀐 것을 준다", c.text.includes('"없는 말" 가 든 글이 없어 바뀐 것을 준다') && c.text.includes("+ 좋아요 1") && !c.text.includes("문단 1."), c.text); }
    { const s = await use("k", { action: "open", url: `${base}/invoice.pdf`, save: true }), f = await use("k", { action: "open", url: `${base}/invoice.pdf`, find: "Invoice" }); check("지키기: 파일을 주는 주소에 save 와 find 를 함께 적으면 받은 파일만 말한다", [s, f].every(x => x.text.includes("내려받음") && !x.text.includes("저장함") && !x.text.includes("웹 화면")) && f.text.includes("파일 안은 찾지 않았다"), [s.text, f.text]); await use("k", { action: "close" }); }
  }
  if (wants("지키기") || wants("멈춘 화면")) {
    // 멈춘 화면에서 read 를 거치지 않고 바로 연다. 같은 사이트의 화면은 같은 프로세스에서 뜨려 하므로 앞 화면이 멈춰 있으면 넘어가지 못한다.
    const stuck = async (id: string) => { await open(id, "/stuck"); await Bun.sleep(1_500); };
    for (const [name, path, fact] of [["같은 사이트", "/like", "문단 40"], ["같은 화면", "/stuck?ms=600000", "멈추는 화면"]] as const) { await stuck("k"); const t = await open("k", path); check(`지키기: 멈춘 화면에서 바로 ${name}의 주소를 연다(${t.ms}ms)`, !t.isError && t.ms < 5_000 && t.text.includes(fact) && !t.text.includes("다 뜨지 않았다"), [t.ms, t.text.slice(0, 300)]); }
    { await stuck("k"); const t = await use("k", { action: "open", url: `${site.far}/like` }); check(`지키기: 멈춘 화면에서 다른 사이트의 주소를 연다(${t.ms}ms)`, !t.isError && t.ms < 3_000 && t.text.includes("문단 40"), [t.ms, t.text.slice(0, 300)]); }
    { await open("k", "/like"); const tab = browser.teamTab("k")!; let late = 0, whole = 0; for (let i = 0; i < 6; i++) { died = 0; void browser.teamTab("k")?.send("Page.crash", {}, { soft: true, timeoutMs: 1_000 }).catch(() => undefined); await Bun.sleep(i * 40); const from = performance.now(), got = await use("k", { action: "read", from: 0 }); late = Math.max(late, got.isError ? sinceDeath(from) : 99_999); whole = Math.max(whole, got.ms); await Bun.sleep(100); await open("k", "/like"); } check(`지키기: 읽는 도중 화면이 죽어도 바로 답한다(여섯 번, 죽었다고 알린 뒤 가장 긴 것 ${late}ms, 부름은 ${whole}ms)`, late < 500 && browser.teamTab("k") !== tab, [late, whole]); }
    { const before = site.puts, t = await open("k", "/type-hang"), c = await use("k", { action: "type", n: at(t.text, '칸 "수량"'), text: "3" }); check(`지키기: 쓰자마자 보내고 멈추면 이미 됐을 수 있다고 한다(${c.ms}ms)`, c.ms < 30_000 && site.puts === before + 1 && c.isError && c.text.includes("이미 됐을 수 있다"), [site.puts - before, c.text]); await use("k", { action: "close" }); }
  }
  if (wants("늦은 자료")) {
    const more = "아직 자료를 불러오는 중이라 빠진 것이 있을 수 있다", sum = "합계 77,000원", told = (name: string, t: { text: string; ms: number }) => check(`늦은 자료: ${name} 아직 오는 중이라고 말한다(${t.ms}ms)`, t.text.includes(more) && !t.text.includes(sum) && !t.text.includes("모두 불러왔다"), t.text.slice(0, 500)), url = `${base}/late-api?ms=9000`;
    { const t = await open("l", "/late-api?ms=1500"); check(`늦은 자료: 곧 오는 것은 기다려 함께 준다(${t.ms}ms)`, t.text.includes(sum) && !t.text.includes("불러오는 중"), t.text); }
    told("열면", await use("l", { action: "open", url }));
    { const t = await use("l", { action: "read" }), u = t.text.includes(sum) ? t : await use("l", { action: "read" }); check(`늦은 자료: 다시 읽으면 온 글을 준다(${t.ms}ms)`, u.text.includes(sum), [t.text, u.text]); }
    told("열면서 찾으면", await use("l", { action: "open", url, find: "합계" })); told("열면서 저장하면", await use("l", { action: "open", url, save: true }));
    { const t = await open("l", "/late-links"); told("링크로 가면", await use("l", { action: "click", n: at(t.text, "늦은 표로") })); const u = await open("l", "/late-links"), c = await use("l", { action: "click", n: at(u.text, "늦은 스크립트로") }); check(`늦은 자료: 링크로 간 화면이 끝내 다 뜨지 않아도 그렇다고 말한다(${c.ms}ms)`, c.text.includes("93번") && c.text.includes("아직 다 뜨지 않았다") && c.ms < 16_000, [c.ms, c.text]); }
    told("스크립트와 자료가 모두 다른 사이트인 화면을 열면", await open("l", `/cdn?of=${encodeURIComponent("/late-api?ms=9000")}`));
    for (const code of [500, 502]) { await open("l", `/cdn?of=${encodeURIComponent(`/sections?code=${code}`)}`); const a = await use("l", { action: "read", all: true }); check(`늦은 자료: 다른 사이트에서 오는 구역 하나가 ${code} 을 받아도${code === 502 ? "(허락하는 머리글 없이)" : ""} 모두 불러왔다고 하지 않는다`, a.text.includes("가 지점 31만 원") && !a.text.includes("나 지점") && a.text.includes("1번 실패했다. 빠진 것이 있을 수 있다"), a.text); }
    for (const [code, say] of [[500, /1번 실패했다. 빠진 것이 있을 수 있다. 다 필요하면 open/], [404, /사이트가 주지 않은 자료가 1개 있다/]] as const) { await open("l", `/sections?code=${code}`); const a = await use("l", { action: "read", all: true }), b = await use("l", { action: "open", url: `${base}/sections?code=${code}`, all: true }); check(`늦은 자료: 뜰 때 구역 하나가 ${code} 을 받으면 모두 불러왔다고 하지 않는다`, a.text.includes("가 지점 31만 원") && say.test(a.text) && [a, b].every(x => !x.text.includes("모두 불러왔다")) && (code === 404 || b.text.includes("다시 열어도 같다")), [a.text, b.text]); }
    { const t = await use("l", { action: "open", url: `${base}/extra`, all: true }), u = await use("l", { action: "open", url: `${base}/extra?again`, all: true }); check("늦은 자료: 관계없는 404 에는 다시 열라고 하지 않고, 스스로 다시 받은 것은 세지 않는다", !t.text.includes("다시 열어") && !t.text.includes("open 으로") && u.text.includes("다시 받은 글 94번") && u.text.includes("모두 불러왔다"), [t.text.slice(0, 300), u.text.slice(0, 300)]); }
    for (const [k, most, whole] of [["sse", 1_500, 5_000], ["fetch", 1_500, 5_000], ["poll", 4_500, 14_000]] as const) { const t = await open("l", `/stream?k=${k}`), a = await use("l", { action: "read", all: true }); check(`늦은 자료: 늘 이어지는 요청(${k})이 있는 화면(열기 ${t.ms}ms, 끝까지 ${a.ms}ms)`, t.ms < most && a.ms < whole && a.text.includes("항목 60번") && !a.text.includes("더 남아 있을 수 있다") && (k === "poll" || t.text.includes("항목 60번") && !t.text.includes("불러오는 중") && a.text.includes("모두 불러왔다")), [t.ms, a.ms, t.text.slice(0, 200), a.text.slice(0, 300)]); }
    { await open("l", "/frame-gone"); await Bun.sleep(1_000); check("늦은 자료: 사라진 프레임의 요청은 잊는다", !browser.teamTab("l")!.holding, [...(Reflect.get(browser.teamTab("l")!, "about") as Map<string, unknown>).values()]); }
    { let t = await open("l", "/jump"); /* 바쁜 Mac 에서 한 번 늘어진 것이면 다시 하면 빠르다(보통 0.2초). 헛되이 기다리는 것이면 또 느리다. */ if (t.ms >= 2_000) t = await open("l", "/jump"); check(`늦은 자료: 뜨자마자 다른 주소로 넘기는 화면(${t.ms}ms)`, t.ms < 2_000 && t.text.includes("문단 40"), [t.ms, t.text.slice(0, 200)]); }
    await use("l", { action: "close" });
  }
  if (wants("여덟")) {
    // 일하는 직원이 여섯을 넘어도 서로의 탭을 닫지 않는다.
    const ids = Array.from({ length: 8 }, (_, i) => `p${i}`), bad: string[] = []; for (const id of ids) busy.add(id);
    await Promise.all(ids.map(async (id, i) => { await Bun.sleep(i * 130); for (let k = 0; k < 4; k++) { const t = await open(id, "/like"); if (t.isError) { bad.push(t.text); continue; } await Bun.sleep(300); const c = await use(id, { action: "click", n: at(t.text, "단추 좋아요") }); if (!c.text.includes("+ 좋아요 1")) bad.push(c.text.slice(0, 120)); } }));
    check("여덟: 여덟 명이 서로 어긋나게 열고 눌러도 화면과 번호가 그대로다(32번)", !bad.length, [bad.length, bad.slice(0, 3)]); for (const id of ids) { busy.delete(id); await use(id, { action: "close" }); }
  }
  if (wants("옮기기")) {
    const t = await open("d", "/drag"), g = (text: string, name: string) => new RegExp(`\\[(g\\d+)\\] ${name}`).exec(text)?.[1] ?? "없음";
    check("옮기기: 끌 수 있는 것에 번호가 붙는다", ["귤 상자", "책 묶음", "쪽지 하나"].every(name => g(t.text, name) !== "없음"), t.text);
    const one = await use("d", { action: "drag", n: g(t.text, "귤 상자"), to: "둘째 차" }); check(`옮기기: 화면 밖의 자리에 놓는다(${one.ms}ms)`, one.text.includes("귤 상자 → 둘째 차"), one.text);
    const two = await use("d", { action: "drag", n: g(t.text, "책 묶음"), to: "첫째 차" }); check(`옮기기: 하나 더(${two.ms}ms)`, two.text.includes("책 묶음 → 첫째 차"), two.text);
    const three = await use("d", { action: "drag", n: g(t.text, "쪽지 하나"), to: "보관함" }); check(`옮기기: 마우스로 만든 끌기(${three.ms}ms)`, three.text.includes("쪽지를 보관함에 넣음"), three.text);
    const whole = await use("d", { action: "read", from: 0 }), knob = await use("d", { action: "drag", n: at(whole.text, "출발 시각\""), to: "07:15" }); check(`옮기기: 손잡이를 값에 맞춘다(${knob.ms}ms)`, knob.text.includes("07:15") && !knob.isError, knob.text);
    const range = await use("d", { action: "drag", n: at(whole.text, "예산\""), to: "370" }); check(`옮기기: 막대 칸도 맞춘다(${range.ms}ms)`, range.text.includes("370만원") && !range.isError, [range.text, whole.text]);
    const none = await use("d", { action: "drag", n: g(t.text, "귤 상자"), to: "셋째 차" }), many = await use("d", { action: "drag", n: g(t.text, "귤 상자"), to: "차" }); check("옮기기: 없는 곳과 여럿인 곳은 까닭을 말하고 옮기지 않는다", none.isError && none.text.includes("찾지 못했다") && many.isError && many.text.includes("군데"), [none.text, many.text]);
  }
  if (wants("칸 제목")) {
    const t = await open("l", "/lanes"), g = (name: string) => new RegExp(`\\[(g\\d+)\\] ${name}`).exec(t.text)?.[1] ?? "없음";
    const one = await use("l", { action: "drag", n: g("복사지"), to: "2호" }); check(`칸 제목: 제목에 놓으면 그 아래 칸에 놓인다(${one.ms}ms)`, one.text.includes("복사지 → 2호"), one.text);
    const two = await use("l", { action: "drag", n: g("의자"), to: g("복사지") }); check("칸 제목: 이미 있는 것 위에 놓아도 그 칸에 놓인다", two.text.includes("의자 → 2호"), two.text);
    const no = await use("l", { action: "drag", n: g("의자"), to: "받지 않는 글" }); check("칸 제목: 받지 않는 곳이면 했다고 하지 않는다", no.isError && no.text.includes("옮기지 않았다"), no.text);
  }
  if (wants("안쪽 목록")) {
    const nums = (text: string) => [...text.matchAll(/줄 (\d+)번/g)].map(m => Number(m[1])), all = Array.from({ length: 100 }, (_, i) => i + 1).join();
    const plain = await use("i", { action: "open", url: `${base}/deep`, all: true }); check("안쪽 목록: 눌러야 더 나오면 모두 불러왔다고 하지 않는다", plain.text.includes('"줄 더 보기" 단추가 남아 있다') && !plain.text.includes("모두 불러왔다"), plain.text);
    const got = await use("i", { action: "open", url: `${base}/deep`, all: true, next: "줄 더 보기" }); check(`안쪽 목록: 맨 아래의 더 보기를 끝까지 누르고 백 줄을 모은다(${got.ms}ms)`, nums(got.text).join() === all, got.text);
    const t = await open("i", "/deep"), rows = t.text.split("\n"), row = rows.findIndex(l => l.includes("줄 10번")), hit = await use("i", { action: "click", n: /\[(e\d+)\]/.exec(rows[row + 1] ?? "")?.[1] ?? "없음" }); check("안쪽 목록: 내리면 다시 그리는 줄의 단추도 바로 그 줄을 누른다", hit.text.includes("고름 10"), [t.text, hit.text]);
    await use("i", { action: "open", url: `${base}/deep` }); const whole = await use("i", { action: "read", all: true, next: "줄 더 보기" }), rows2 = whole.text.split("\n"), num = (i: number) => /\[(e\d+)\]/.exec(rows2[rows2.findIndex(l => l.includes(`줄 ${i}번`)) + 1] ?? "")?.[1] ?? "없음";
    const [n87, n4] = [num(87), num(4)], a87 = await use("i", { action: "click", n: n87 }), a4 = await use("i", { action: "click", n: n4 }); check(`안쪽 목록: 모은 뒤에는 지금 보이지 않는 줄도 찾아가 누른다(${a87.ms}ms, ${a4.ms}ms)`, a87.text.includes("고름 87") && a4.text.includes("고름 4"), [n87, n4, a87.text, a4.text]);
    await use("i", { action: "read", all: true }); const old = await use("i", { action: "read", find: "줄 50번" }), top = /줄 (\d+)번\n\[(e\d+)\]/.exec((await use("i", { action: "read", from: 0 })).text), edge = await use("i", { action: "click", n: top?.[2] ?? "없음" }), hit93 = await use("i", { action: "click", n: /줄 50번\n\[(e\d+)\]/.exec(old.text)?.[1] ?? "없음" }); check("안쪽 목록: 모은 뒤의 글 찾기는 보이지 않는 줄도 찾고 그 번호를 누를 수 있다", old.text.includes("앞서 끝까지 모은 목록") && hit93.text.includes("고름 50"), [old.text, hit93.text]); check("안쪽 목록: 보이는 줄의 맨 위 것도 바로 그 줄을 누른다", !!top && edge.text.includes(`고름 ${top[1]}`), [top?.[1], edge.text]);
    const block = await use("i", { action: "open", url: `${base}/blocks`, all: true, next: "다음 ▶" }), ids = [...block.text.matchAll(/^(\d+) \| 글/gm)].map(m => Number(m[1])); check(`안쪽 목록: '다음'이 다섯 쪽씩 뛰어도 한 쪽씩 모은다(${block.ms}ms)`, ids.join() === Array.from({ length: 36 }, (_, i) => i + 1).join(), block.text);
  }
  if (wants("되풀이")) {
    const cards = (text: string) => [...text.matchAll(/별점 (\d)점\n(V\d+)\n(.+)\n\[(e\d+)\] 단추 담당 지정/g)], want = CARDS.map(c => `${c.star} ${c.id} ${c.text}`).join("\n"), file = (text: string) => readFileSync(join(work, "c", /저장함: (.+?) \(/.exec(text)![1]!), "utf8"), same = (text: string) => cards(text).map(m => `${m[1]} ${m[2]} ${m[3]}`).join("\n") === want;
    const part = await use("c", { action: "open", url: `${base}/cards`, all: true, save: true }), rest = await use("c", { action: "read", all: true, next: "후기 더 보기", save: true }), body = file(rest.text);
    check(`되풀이: 별점과 단추가 같은 ${CARDS.length}장을 한 줄도 빠뜨리지 않고 차례로 모은다(${part.ms}ms, 이어서 ${rest.ms}ms)`, same(body) && rest.text.includes("모두 불러왔다"), [cards(body).length, rest.text.slice(0, 400)]);
    const whole = await use("c", { action: "open", url: `${base}/cards`, all: true, next: "후기 더 보기", save: true }), all = file(whole.text), n = (i: number) => cards(all)[i]![4]!; check(`되풀이: 처음부터 한 번에 모아도 같다(${whole.ms}ms)`, same(all), [cards(all).length, whole.text.slice(0, 400)]);
    for (const i of [200, 4, 120]) { const hit = await use("c", { action: "click", n: n(i) }); check(`되풀이: 멀리 있는 줄로 바로 가서 누르고, 읽지 않은 답을 기다리지 않는다(${hit.ms}ms)`, hit.text.includes(`지정함 ${CARDS[i]!.id}`) && hit.ms < 2_000 && !hit.text.includes("기다리는 중"), hit.text.slice(0, 500)); }
  }
  if (wants("물음")) {
    const t = await open("q", "/asks"), n = at(t.text, "단추 해지"), first = await use("q", { action: "click", n }); check("물음: 답을 적지 않으면 취소하고 차례로 답하는 법을 말한다", first.text.includes("취소했다") && first.text.includes("answers"), first.text);
    const kept = await use("q", { action: "click", n, answers: ["확인", "확인"] }); check("물음: 알림창의 말을 전한다", kept.text.includes('알림창으로 "구독을 유지합니다."'), kept.text);
    const short = await use("q", { action: "click", n, answers: ["확인", "취소"] }); check("물음: 적어 두지 않은 물음은 확인하지 않는다", !short.text.includes("해지함") && short.text.includes("해지 사유를 적어"), short.text);
    const done = await use("q", { action: "click", n, answers: ["확인", "취소", "사용하지 않음"] }); check("물음: 창마다 다르게 답하고 글을 적는다", done.text.includes("해지함: 사용하지 않음"), done.text);
  }
  if (wants("올리기")) {
    const { cwd } = who("u"); await Bun.write(join(cwd, "표.csv"), "가,1"); await Bun.write(join(cwd, "둘.txt"), "둘"); await Bun.write(join(cwd, ".env"), "비밀"); await Bun.write(join(work, "밖.txt"), "밖");
    const t = await open("u", "/send-file"), n = at(t.text, "파일 고르기"), hidden = at(t.text, "단추 숨은 칸으로");
    for (const bad of [".env", "../밖.txt", "없음.txt"]) { const got = await use("u", { action: "upload", n, files: [bad] }); check(`올리기: ${bad} 는 올리지 않는다`, got.isError, got.text); }
    const put = await use("u", { action: "upload", n, files: ["표.csv"] }), sent = await use("u", { action: "click", n: at(t.text, "단추 보내기") }); check(`올리기: 고르고 보내면 내용이 간다(${put.ms}ms)`, !put.isError && sent.text.includes("표.csv 가,1"), [put.text, sent.text]);
    const again = await open("u", "/send-file"), both = await use("u", { action: "upload", n: at(again.text, "단추 숨은 칸으로") || hidden, files: ["표.csv", "둘.txt"] }); check("올리기: 숨은 칸을 여는 단추로 둘을 함께 올린다", both.text.includes("표.csv+둘.txt"), both.text);
  }
  if (wants("쪽 넘기기")) {
    const all = await use("p", { action: "open", url: `${base}/pager`, all: true, next: "다음" }), rows = (text: string) => [...text.matchAll(/^(\d+) \| 공고 이름/gm)].map(m => Number(m[1]));
    check(`쪽 넘기기: 네 쪽을 한 번에 모으고 줄이 빠지거나 겹치지 않는다(${all.ms}ms)`, rows(all.text).join() === Array.from({ length: 35 }, (_, i) => i + 1).join() && all.text.includes("4번째 화면까지"), all.text);
    const t = await open("p", "/pager"), num = await use("p", { action: "read", all: true, next: at(t.text, "] 2").length ? "2" : "2" }); check("쪽 넘기기: 숫자만 있는 쪽도 차례로 넘긴다", rows(num.text).length === 35, num.text);
    const more = await use("p", { action: "open", url: `${base}/more`, all: true, next: "후기 더 보기" }), got = [...more.text.matchAll(/후기 (\d+)번/g)].map(m => Number(m[1])); check(`쪽 넘기기: 더 보기를 끝까지 누른다(${more.ms}ms)`, got.join() === Array.from({ length: 90 }, (_, i) => i + 1).join(), more.text);
    const saved = await use("p", { action: "open", url: `${base}/pager`, all: true, next: "다음", save: true }); check("쪽 넘기기: 파일로도 받는다", saved.text.includes("저장함:"), saved.text);
    const no = await use("p", { action: "read", all: true, next: "보내기" }); check("쪽 넘기기: 넘기는 단추가 아니면 누르지 않는다", no.isError, no.text);
  }
  if (wants("앱 주소")) {
    const own = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-team-home-"))), since = new Date(), other = new OwnBrowser({ home: own, explicit, allowLocal: true, install: { created: () => {} }, spawn: boxed }), hands = new BrowserTeam({ browser: other, agent: new AgentInstall({ dir: other.dir, explicit: agentPath }), sessionKey: () => "1", busy: () => true, tell: () => {} });
    const go = async (args: BrowserToolArgs) => { const got = await hands.run(who("app"), args); return { text: got.text, isError: !!got.isError }; };
    try {
      const auto = await go({ action: "open", url: `${base}/apps-auto` }); check("앱 주소: 열자마자 앱을 부르는 화면도 그대로 읽고 막았다고 말한다", auto.text.includes("본문 86번") && auto.text.includes("다른 앱을 여는 주소(mailto:)"), auto.text);
      await go({ action: "open", url: `${base}/apps` });
      for (const name of ["편지 쓰기", "앱 열기", "새 창 편지", "프레임으로 열기"]) { const t = await go({ action: "read", from: 0 }), c = await go({ action: "click", n: at(t.text, `단추 ${name}`) }); check(`앱 주소: '${name}'은 막고 말한다`, c.text.includes("다른 앱을 여는 주소("), c.text); }
      const t = await go({ action: "read", from: 0 }), c = await go({ action: "click", n: at(t.text, "단추 세기") }); check("앱 주소: 그 뒤에도 화면이 그대로 있고 누르기가 된다", t.text.includes("본문 83번") && c.text.includes("눌림 1"), [t.text, c.text]);
      const login = await other.session(); await login.open(`${base}/apps`); await login.size(800, 600); let seen = await login.shot(); for (let y = 150; !seen.app && y < 260; y += 12) { await login.input({ kind: "tap", x: 40 / 800, y: y / 600 }); await Bun.sleep(100); seen = await login.shot(); } check("앱 주소: 로그인 탭에서도 막고, 보는 화면에 알린다", !!seen.app && seen.origin === base, { ...seen, image: "" }); await login.close();
      // 이 Mac 의 주소는 그대로 막히고, 막힌 화면에서 chrome: 으로 가도 브라우저가 죽지 않는다.
      const raw = await other.openTeam("raw"), blocked: string[] = []; for (const u of ["http://localhost:1/", "http://[::1]:1/", "http://0.0.0.0:1/", "file:///etc/hosts", "http://localhost/"]) blocked.push(await raw.navigate(u, 8_000)); check("앱 주소: 이 Mac 의 주소와 파일은 여전히 열리지 않는다", blocked.every(x => x === "failed"), blocked);
      const [frame] = await raw.frames(); await raw.run(frame!, () => { location.href = "chrome://version"; }).catch(() => undefined); await Bun.sleep(1_000); await raw.navigate("chrome://version", 5_000).catch(() => ""); check("앱 주소: 막힌 화면에서 chrome: 으로 가도 살아 있다", await raw.navigate(`${base}/like`, 8_000) === "ok");
    } finally { await hands.stop(); await other.close(); rmSync(runOf(other.dir), { recursive: true, force: true }); rmSync(own, { recursive: true, force: true }); }
    const tried = opens(since); check("앱 주소: macOS 에 앱 열기를 한 번도 부탁하지 않았다", !tried.length, tried);
  }
  if (wants("쉬기")) {
    const t = await open("z", "/like"); busy.clear(); await Bun.sleep(16_500); const c = await use("z", { action: "click", n: at(t.text, "단추 좋아요") }); check(`쉬기: 얼었다가 깨어 이어서 누른다(${c.ms}ms)`, c.text.includes("+ 좋아요 1"), c.text);
    const ours = await ownBrowsers(systemProcesses, [join(home, "browser"), browser.install.current()!.root], profile), low = Bun.spawnSync(["/bin/ps", "-o", "pri=", "-p", ours.map(one => one.pid).join(",")]).stdout.toString().trim().split("\n").map(Number); check("쉬기: 깨운 탭의 프로세스가 가장 낮은 우선순위(4)로 남지 않는다", low.length > 1 && low.every(pri => pri > 4), low);
  }
} finally {
  await team.stop(); await browser.close(); site.stop();
  const left = await alive(), dead = daemons.every(d => d.closed); check("끝: 브라우저도 데몬도 남지 않았다", left === 0 && dead, [left, dead]);
  const run = runOf(browser.dir), kept = [run, join(browser.dir, "agent/run")].flatMap(d => existsSync(d) ? readdirSync(d).filter(f => f.startsWith(`s${process.pid.toString(36)}`)) : []); check("끝: 데몬이 적은 파일(붙은 주소와 탭)도 남지 않았다", !kept.length, kept); rmSync(run, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true });
}
say(`${failed ? `실패 ${failed}개` : "모두 통과"} (${Math.round((Date.now() - started) / 1_000)}초, 부하 ${load()})`);
process.exit(failed ? 1 : 0);
