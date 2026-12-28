// AI 팀의 browser 도구가 아끼면서도 빠뜨리거나 느려지지 않는지 재고, 합격선을 넘으면 실패한다. 견주는 기준선은 아무것도 줄이지 않은 agent-browser(동작마다 전체 snapshot)다.
//   IAMCEO_BROWSER_PATH=… IAMCEO_AGENT_BROWSER_PATH=… bun scripts/browser-budget.ts [--part=facts,chars,opens,tasks,huge,ads,weight,rest,server] [--times=3] [--off] [--record]
//   facts 는 정답 목록(빠짐 0, 또는 빠졌다고 말함), chars 는 AI 가 받는 글자 수, opens 는 가벼운 화면을 여는 시간, tasks 는 기준선과 견주기, huge 는 아주 긴 문서, ads 는 광고 프레임이 많은 화면을 되풀이해 열기, weight 는 메모리와 얼린 탭의 CPU, rest 는 쉴 때 프로세스 0개, server 는 서버의 쉴 때 CPU.
//   --off 는 최적화를 하나씩 꺼서도 재고, --record 는 늘 도는 시험(tests/browser-budget.test.ts)이 쓰는 화면 구조를 다시 적는다.
// 사이트는 127.0.0.1 의 가짜(scripts/browser-site.ts), 홈은 임시 폴더다. 시간은 바쁜 Mac 에서 크게 흔들리므로 기준선과 번갈아 재어 가운데 값끼리만 견준다.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserToolArgs } from "../shared/types.ts";
import { z } from "zod";
import { systemProcesses } from "../server/process-tree.ts";
import { AgentDaemon, AgentInstall } from "../server/site-browser/agent.ts";
import { BROWSER_LIMITS, OwnBrowser } from "../server/site-browser/browser.ts";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import { BrowserTeam, TEAM_LIMITS, type TeamPort } from "../server/site-browser/team.ts";
import { BROWSER_DESCRIPTION, BrowserSchema } from "../server/agent-tools.ts";
import { browserSite, FACTS, FEED, lost, PAGES, ROWS, TRUTHS } from "./browser-site.ts";
import { serverIdle } from "./browser-server-idle.ts";

const arg = (name: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.split("=")[1], explicit = process.env.IAMCEO_BROWSER_PATH, agentPath = process.env.IAMCEO_AGENT_BROWSER_PATH;
if (!explicit || !agentPath) { console.log("IAMCEO_BROWSER_PATH 와 IAMCEO_AGENT_BROWSER_PATH 로 실행 파일을 주세요"); process.exit(2); }
const say = console.log; console.log = (...a: unknown[]) => { if (!String(a[0]).startsWith("[browser] ")) say(...a); };
const site = browserSite(), { base } = site, home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-budget-home-"))), work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-budget-work-"))), profile = join(home, "browser/profile");
const browser = new OwnBrowser({ home, explicit, allowLocal: true, install: { created: () => {} } }), agent = new AgentInstall({ dir: browser.dir, explicit: agentPath });

/** 과제가 부르는 것. 돌려주는 글이 AI 가 받는 글이다. */
interface Hand { calls: number; chars: number; longest: number; open(path: string): Promise<string>; click(name: string): Promise<string>; fill(what: [string, string | true][]): Promise<string>; find(words: string): Promise<string>; whole(): Promise<string>; every(): Promise<string>; file(): string | null }
const refAt = (text: string, name: string, mark: RegExp): string => { for (const line of text.split("\n")) { const i = line.indexOf(name); if (i < 0) continue; const all = [...line.matchAll(mark)].map(m => ({ ref: m[1]!, at: m.index })), before = all.filter(m => m.at < i).at(-1) ?? all[0]; if (before) return before.ref; } throw new Error(`없음: ${name}`); };

class Ours implements Hand {
  calls = 0; chars = 0; longest = 0; private page = ""; private files: string[] = [];
  constructor(private readonly team: BrowserTeam, private readonly member: { id: string; cwd: string }) {}
  private async use(args: BrowserToolArgs): Promise<string> { this.calls++; const { text, isError } = await this.team.run(this.member, args); this.chars += text.length + JSON.stringify(args).length; this.longest = Math.max(this.longest, text.length); if (isError) throw new Error(text); this.files.push(...[...text.matchAll(/(?:내려받음|저장함): (.+?) \(/g)].map(m => m[1]!)); if (/\[e\d+\]/.test(text)) this.page = `${text}\n${this.page}`; return text; }
  private async rest(text: string): Promise<string> { let all = text; for (let next; (next = /이어서 read from=(\d+)/.exec(text)?.[1]);) all += `\n${text = await this.use({ action: "read", from: Number(next) })}`; return all; }
  private n(name: string): string { return refAt(this.page, name, /\[(e\d+)\]/g); }
  open(path: string) { this.page = ""; return this.use({ action: "open", url: base + path }); }
  click(name: string) { return this.use({ action: "click", n: this.n(name) }); }
  fill(what: [string, string | true][]) { return this.use({ steps: what.map(([name, value]) => value === true ? { action: "click", n: this.n(name) } : { action: name.startsWith("고르기") ? "select" : "type", n: this.n(name), text: value }) }); }
  find(words: string) { return this.use({ action: "read", find: words }); }
  whole() { return this.rest(this.page); }
  async every() { const text = await this.use({ action: "read", all: true, save: true }); return `${text}\n${readFileSync(join(this.member.cwd, this.files.at(-1)!), "utf8")}`; }
  file() { const path = this.files.find(f => f.endsWith(".csv")); return path ? readFileSync(join(this.member.cwd, path), "utf8") : null; }
}
/** 우리 다리가 링크에 얹은 주소는 기준선의 글자로 치지 않는다. */
const bare = (tree: string) => tree.replace(/: \u0002\S*/g, "");
/** 줄이지 않은 agent-browser: 동작 하나에 부름 하나, 그 뒤 전체 snapshot 에 부름 하나. */
class Plain implements Hand {
  calls = 0; chars = 0; longest = 0; private page = "";
  constructor(private readonly daemon: AgentDaemon, private readonly id: string) {}
  private async use(command: Record<string, unknown>): Promise<any> { this.calls++; browser.bridge.link(this.id)!.begin(false); const reply = await this.daemon.call(command); if (!reply.success) throw new Error(reply.error); return reply.data; }
  private async look(): Promise<string> { const text = bare(String((await this.use({ action: "snapshot" })).snapshot)); this.chars += text.length; this.longest = Math.max(this.longest, text.length); return this.page = text; }
  private at(name: string): string { return `@${refAt(this.page, name.replace(/^(?:칸|고르기|단추) /, ""), /ref=(e\d+)/g)}`; }
  async open(path: string) { await this.use({ action: "navigate", url: base + path }); return this.look(); }
  async click(name: string) { await this.use({ action: "click", selector: this.at(name) }); return this.look(); }
  async fill(what: [string, string | true][]) { for (const [name, value] of what) await this.use(value === true ? { action: "click", selector: this.at(name) } : name.startsWith("고르기") ? { action: "select", selector: this.at(name), values: [value] } : { action: "fill", selector: this.at(name), value }); return this.look(); }
  find() { return this.look(); }
  async whole() { return this.page; }
  async every() { let text = await this.look(); for (let i = 0; i < 20; i++) { await this.use({ action: "scroll", direction: "down", amount: 3_000 }); await Bun.sleep(200); const next = await this.look(); if (next === text) break; text = next; } return text; }
  file() { const tab = browser.teamTab(this.id), item = [...tab?.downloads.values() ?? []].find(one => one.state === "done"); return item ? readFileSync(item.path, "utf8") : null; }
}
const has = (text: string, ...words: string[]) => words.every(w => text.includes(w));
const TASKS: [string, (h: Hand) => Promise<boolean>][] = [
  ["로그인된 표 읽기", async h => has(await h.open("/enter"), "2026-12-01", "겨울 정산", "1,204,500", "완료")],
  ["여섯 쪽 넘기며 모으기", async h => { let all = await h.open("/list?p=1"); for (let i = 2; i <= PAGES.length; i++) all += await h.click("다음"); return PAGES.flat().every(r => has(all, r.no, String(r.count))); }],
  ["양식 채우기", async h => { const n = site.posted.length; await h.open("/form"); const out = await h.fill([['칸 "이름"', "지어낸 이"], ['칸 "전화"', "010-0000-0000"], ['고르기 "지역"', "부산"], ["안내를 읽음", true], ['칸 "내용"', "빠른 처리"], ["신청\"", true]].map(([a, b]) => [a === "신청\"" ? (h instanceof Ours ? "단추 신청" : '"신청"') : a, b]) as [string, string | true][]); const got = site.posted.at(-1); return site.posted.length === n + 1 && got?.name === "지어낸 이" && got.city === "b" && got.agree === "yes" && has(out, `A-${n + 1}`); }],
  ["긴 문서에서 찾기", async h => { await h.open("/doc"); return has(await h.find("37개월"), "보관 기간은 37개월"); }],
  ["파일 받기", async h => { await h.open("/enter"); await h.click("거래 내역 내려받기"); for (let i = 0; i < 50 && !h.file(); i++) await Bun.sleep(100); return !!h.file()?.startsWith("날짜,금액"); }],
  ["프레임 속 누르기", async h => { await h.open("/frames"); return has(await h.click("프레임 2 단추"), "프레임 2 눌림"); }],
  ["500줄 표 모두", async h => { await h.open("/table"); const all = await h.whole(); return ROWS.every(r => has(all, r.no, r.sum)); }],
  ["끝없는 목록 모두", async h => { await h.open("/feed"); const all = await h.every(); return FEED.every(f => all.includes(f)); }],
  ["접힌 글 펼쳐 읽기", async h => { await h.open("/folded"); return has(await h.click("교환"), FACTS[2]!) && has(await h.click("환불"), FACTS[0]!); }],
  ["같은 화면에서 여러 번 누르기", async h => { await h.open("/like"); let out = ""; for (let i = 0; i < 6; i++) out = await h.click(h instanceof Ours ? "단추 좋아요" : '"좋아요"'); return out.includes("좋아요 6"); }],
];
const middle = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
interface Score { ok: number; ms: number; calls: number; chars: number; longest: number }
let seq = 0;
async function round(kind: "ours" | "plain", tasks: typeof TASKS, off: TeamPort["off"] = {}): Promise<Score[]> {
  const begun = performance.now(), id = `t${++seq}`, cwd = join(work, id); mkdirSync(cwd, { recursive: true });
  const team = new BrowserTeam({ browser, agent, sessionKey: () => "1", busy: () => true, tell: () => {}, off });
  let hand: () => Hand, end: () => Promise<void>;
  if (kind === "ours") { await team.run({ id, cwd }, { action: "open", url: `${base}/late` }); hand = () => new Ours(team, { id, cwd }); end = () => team.clear(); }
  else { await browser.openTeam(id); const { link: _, ...to } = browser.bridge.open(id), daemon = await AgentDaemon.start(agentPath!, browser.dir, to); hand = () => new Plain(daemon, id); end = async () => { await daemon.stop(); browser.bridge.close(id); await browser.closeTeam(id); }; }
  const readyMs = Math.round(performance.now() - begun), out: Score[] = [];
  for (const [name, task] of tasks) { const h = hand(), at = performance.now(); let ok = false; try { ok = await task(h); } catch (e) { say(`  (${kind} ${name}: ${(e as Error).message.slice(0, 200)})`); } out.push({ ok: Number(ok), ms: Math.round(performance.now() - at), calls: h.calls, chars: h.chars, longest: h.longest }); }
  const done = performance.now(); await end();
  if (process.argv.includes("--each")) say(`  ${kind} 준비 ${readyMs}ms, 치우기 ${Math.round(performance.now() - done)}ms, ${out.map(o => o.ms).join(" ")} (부하 ${load().split(" ")[1]})`);
  return out;
}
let failed = 0;
const check = (name: string, ok: boolean, more: unknown = "") => { if (!ok) failed++; say(ok ? "통과" : "실패", name, ok ? "" : more); };
const load = () => Bun.spawnSync(["/usr/sbin/sysctl", "-n", "vm.loadavg"]).stdout.toString().trim();
const merge = (runs: Score[][]): Score[] => runs[0]!.map((_, i) => ({ ok: Math.min(...runs.map(r => r[i]!.ok)), ms: middle(runs.map(r => r[i]!.ms)), calls: middle(runs.map(r => r[i]!.calls)), chars: middle(runs.map(r => r[i]!.chars)), longest: middle(runs.map(r => r[i]!.longest)) }));
const sum = (s: Score[], key: keyof Score) => s.reduce((n, x) => n + x[key], 0);
const ours = () => ownBrowsers(systemProcesses, [browser.install.current()!.root], profile);
/** 겹쳐 세지 않은 메모리(MB)와 프로세스의 갈래. */
const footprint = async () => {
  const found = await ours(), kinds = new Map<string, number>();
  let mb = 0;
  for (const { pid, command } of found) {
    const m = /(?:phys_footprint|Footprint):\s*([\d.]+)\s*(KB|MB|GB)/i.exec(Bun.spawnSync(["/usr/bin/footprint", "-p", String(pid)]).stdout.toString()), size = m ? Number(m[1]) * ({ KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>)[m[2]!.toUpperCase()]! : 0, kind = /--type=([\w-]+)/.exec(command)?.[1] ?? "browser";
    mb += size; kinds.set(kind, (kinds.get(kind) ?? 0) + size);
  }
  return { count: found.length, mb: Math.round(mb), kinds: [...kinds].sort((x, y) => y[1] - x[1]).map(([kind, size]) => `${kind} ${Math.round(size)}`).join(", ") };
};
const cpuTime = async () => { const pids = (await ours()).map(p => p.pid); return new Map(Bun.spawnSync(["/bin/ps", "-o", "pid=,time=", "-p", pids.join(",")]).stdout.toString().trim().split("\n").map(line => { const [pid = "", t = ""] = line.trim().split(/\s+/), [m = "0", sec = "0"] = t.split(":"); return [pid, Number(m) * 60 + Number(sec)] as const; })); };
const cpuFor = async (ms: number) => { const before = await cpuTime(); await Bun.sleep(ms); return [...await cpuTime()].reduce((n, [pid, t]) => n + t - (before.get(pid) ?? 0), 0); };
/** 그동안 이 프로세스(운영에서는 IAMCEO 서버)가 다른 일을 못 한 가장 긴 시간. */
const stall = async <T>(work: () => Promise<T>): Promise<{ got: T; ms: number; stuck: number }> => { let last = performance.now(), stuck = 0; const at = last, timer = setInterval(() => { const now = performance.now(); stuck = Math.max(stuck, now - last - 5); last = now; }, 5); try { const got = await work(); return { got, ms: Math.round(performance.now() - at), stuck: Math.round(Math.max(stuck, performance.now() - last)) }; } finally { clearInterval(timer); } };
const fresh = (id: string, more: Partial<TeamPort> = {}) => { const cwd = join(work, id); mkdirSync(cwd, { recursive: true }); const team = new BrowserTeam({ browser, agent, sessionKey: () => "1", busy: () => true, tell: () => {}, ...more }); return { team, use: async (args: BrowserToolArgs, as = id) => { const at = join(work, as); mkdirSync(at, { recursive: true }); const got = await team.run({ id: as, cwd: at }, args); return got.text; } }; };
/** 브라우저를 껐다가 새로 켜게 한다. */
const cold = () => (browser as unknown as { stop(): Promise<void> }).stop();
const comma = (n: number) => n.toLocaleString("en-US");
const LIMIT = { answer: 13_500, same: 200, small: 500, find: 1_500, save: 1_500, stuck: 250, /** 가벼운 화면을 여는 시간이 기준선보다 이만큼 넘게 길면 안 된다. */ open: 180 } as const;

/** 화면마다 정답 목록. 줄이지 않은 것에서도 재어 무엇이 원래 없던 것인지 함께 적는다. */
async function facts(): Promise<void> {
  const { team, use } = fresh("facts"), record: Record<string, string> = {};
  await browser.openTeam("base"); const { link: _, ...to } = browser.bridge.open("base"), daemon = await AgentDaemon.start(agentPath!, browser.dir, to), only = arg("only");
  say("\n| 화면 | 기준선: 말없이 빠짐 | 우리 것: 말없이 빠짐 | 기준선 글자 | 우리 글자 |\n|---|---|---|---|---|");
  let base0 = 0, ours0 = 0;
  for (const truth of TRUTHS.filter(t => !only || t.path.includes(only))) {
    browser.bridge.link("base")!.begin(false); await daemon.call({ action: "navigate", url: base + truth.path }); await Bun.sleep(1_500);
    browser.bridge.link("base")!.begin(false); const raw = String((await daemon.call({ action: "snapshot" })).data?.snapshot ?? ""); record[truth.path] = raw;
    let part = await use({ action: "open", url: base + truth.path }), text = part, chars = part.length;
    for (let next; (next = /이어서 read from=(\d+)/.exec(part)?.[1]);) { part = await use({ action: "read", from: Number(next) }); chars += part.length; text += `\n${part}`; }
    // 기준선은 빠졌다고 말하는 법이 없다. 남의 글과 견주려고 told 와 extra 도 빠진 것으로 센다.
    const plain = lost(truth, raw, true), was = plain.gone.length + lost({ path: "", facts: [...truth.told?.facts ?? [], ...truth.extra ?? []] }, raw, true).gone.length, now = lost(truth, text), n = now.gone.length + now.untold.length;
    base0 += was; ours0 += n;
    say(`| ${truth.path} | ${was} | ${n} | ${comma(bare(raw).length)} | ${comma(chars)} |`);
    if (n) { check(`정답: ${truth.path}`, false, JSON.stringify([now, text.slice(0, 1_500)])); if (process.argv.includes("--raw")) say(raw.slice(0, 3_000)); }
  }
  check(`정답 목록: 말없이 빠진 것 ${ours0}개(기준선 ${base0}개)`, ours0 === 0);
  await daemon.stop(); browser.bridge.close("base"); await browser.closeTeam("base"); await team.stop();
  if (process.argv.includes("--record")) { const keep = ["/enter", "/list?p=2", "/news", "/form", "/values", "/frames", "/shadow", "/folded", "/canvas", "/rules", "/nested", "/marks"]; writeFileSync(join(import.meta.dir, "../tests/fixtures/browser-trees.json"), `${JSON.stringify(Object.fromEntries(keep.map(path => [path, record[path]!.replaceAll(base, "http://a.test").replaceAll(site.far, "http://b.test")])), null, 1)}\n`); say("tests/fixtures/browser-trees.json 을 다시 적었다"); }
}

/** 동작마다 AI 가 받는 글자 수. */
async function chars(): Promise<void> {
  const { team, use } = fresh("chars"), { $schema: _, ...schema } = z.toJSONSchema(BrowserSchema) as Record<string, unknown>, part = (name: string) => readFileSync(join(import.meta.dir, "../server/roles/parts", name), "utf8").length;
  const always = { 설명: BROWSER_DESCRIPTION.length, 도구: BROWSER_DESCRIPTION.length + JSON.stringify(schema).length, 지침: part("site-login-own.md") };
  say(`\n웹 일을 하지 않아도 늘 실리는 것: browser 도구 ${comma(always.도구)}자(설명 ${always.설명}자), 지침 두 줄 ${always.지침}자, 로그인 지침 ${part("site-login.md")}자`);
  check("늘 실리는 것: 설명 700자, 도구 2,300자, 지침 두 줄 안쪽", always.설명 < 700 && always.도구 < 2_300 && readFileSync(join(import.meta.dir, "../server/roles/parts/site-login-own.md"), "utf8").trim().split("\n").length <= 2, always);
  const n = (text: string, name: string) => refAt(text, name, /\[(e\d+)\]/g), rows: [string, string, number, number][] = [], add = (page: string, name: string, text: string, most: number) => { rows.push([page, name, text.length, most]); return text; };
  for (const path of ["/like", "/form", "/news", "/table", "/doc"]) {
    const page = add(path, "열기", await use({ action: "open", url: base + path }), LIMIT.answer);
    add(path, "다시 읽기(그대로)", await use({ action: "read" }), LIMIT.same);
    if (path === "/like") { add(path, "누르기", await use({ action: "click", n: n(page, "단추 좋아요") }), LIMIT.small); add(path, "누르기(바뀐 것 없음)", await use({ action: "click", n: n(page, "아무 일 없음") }), LIMIT.same); }
    if (path === "/form") { add(path, "쓰기", await use({ action: "type", n: n(page, '칸 "이름"'), text: "지어낸 이" }), LIMIT.small); add(path, "고르기", await use({ action: "select", n: n(page, '고르기 "지역"'), text: "부산" }), LIMIT.small); }
    if (path === "/table") { add(path, "이어 읽기", await use({ action: "read", from: Number(/이어서 read from=(\d+)/.exec(page)![1]) }), LIMIT.answer); add(path, "찾기", await use({ action: "read", find: "T-1433" }), LIMIT.find); add(path, "파일로", await use({ action: "read", save: true }), LIMIT.save); }
    if (path === "/doc") add(path, "열면서 찾기", await use({ action: "open", url: base + path, find: "37개월" }), LIMIT.find);
  }
  say("\n| 화면 | 동작 | 글자 | 한도 |\n|---|---|---|---|"); for (const [page, name, got, most] of rows) say(`| ${page} | ${name} | ${comma(got)} | ${comma(most)} |`);
  check("동작마다 글자 수가 한도 안이다", rows.every(([, , got, most]) => got <= most), rows.filter(([, , got, most]) => got > most));
  await team.stop();
}

/** 가벼운 화면을 같은 사이트 안에서 이어 여는 시간. 기준선(여는 명령과 전체 snapshot)과 한 번씩 번갈아 재어 가운데 값끼리 견준다. 우리 것은 앞 화면이 멈췄는지, 자료가 더 오는지, 내리면 더 나오는지까지 본 시간이다. */
async function opens(): Promise<void> {
  const { team, use } = fresh("opens"), times = Math.max(15, Number(arg("times") ?? 25)), pages = ["/like", "/list?p=1", "/form"];
  await browser.openTeam("base"); const { link: _, ...to } = browser.bridge.open("base"), daemon = await AgentDaemon.start(agentPath!, browser.dir, to), plain = async (command: Record<string, unknown>) => { browser.bridge.link("base")!.begin(false); return daemon.call(command); };
  // 바쁜 Mac 에서는 한 번 튄 것만으로 넘는다. 넘으면 두 번까지 다시 잰다: 느려진 것이면 세 번 모두 넘는다(고치기 전에는 세 번 모두 317ms 넘게 더 걸렸다).
  let took: { ours: number[]; base: number[] }, a = 0, b = 0;
  for (let round = 0; round < 3; round++) {
    took = { ours: [], base: [] };
    // 첫 번은 붙는 시간이 섞이므로 버린다.
    for (let i = -1; i < times; i++) for (const kind of i % 2 ? ["ours", "base"] as const : ["base", "ours"] as const) {
      const url = base + pages[(i + 3) % pages.length], at = performance.now();
      if (kind === "ours") await use({ action: "open", url }); else { await plain({ action: "navigate", url }); await plain({ action: "snapshot" }); }
      if (i >= 0) took[kind].push(Math.round(performance.now() - at));
      await Bun.sleep(200);
    }
    a = middle(took.base); b = middle(took.ours);
    if (b <= a + LIMIT.open) break;
    say(`가벼운 화면 열기 가운데 ${b}ms, 기준선 ${a}ms(부하 ${load()})`);
  }
  check(`가벼운 화면 열기 ${times}번: 가운데 ${b}ms(기준선 ${a}ms, 합격선 기준선 + ${LIMIT.open}ms)`, b <= a + LIMIT.open, took!);
  await daemon.stop(); browser.bridge.close("base"); await browser.closeTeam("base"); await team.stop();
}

/** 아주 긴 문서: 멈추지 않고, 함께 쓰는 다른 직원의 탭과 서버를 붙들지 않는다. */
async function huge(): Promise<void> {
  const { team, use } = fresh("huge"), sizes = (arg("sizes") ?? "6000,20000,60000").split(",").map(Number);
  await use({ action: "open", url: `${base}/like` }, "other");
  say("\n| 항목 | 열기 | 찾기 | 글자 | 서버가 멈춘 가장 긴 시간 | 읽은 길 |\n|---|---|---|---|---|---|");
  for (const size of sizes) {
    const one = await stall(() => use({ action: "open", url: `${base}/huge?n=${size}` })), two = await stall(() => use({ action: "read", find: "마지막 줄 777" })), other = await use({ action: "read" }, "other");
    say(`| ${comma(size)} | ${one.ms}ms | ${two.ms}ms | ${/전체 ([\d,]+)자/.exec(one.got)?.[1] ?? "?"} | ${one.stuck}ms, ${two.stuck}ms | ${one.got.includes("글만 읽었다") ? "글만" : "구조"} |`);
    check(`아주 긴 문서 ${comma(size)}: 맨 끝의 글을 찾고, 다른 직원의 화면은 그대로다`, one.got.includes("[웹 화면 끝]") && two.got.includes("마지막 줄 777") && other.includes("앞서 준 화면과 같다"), [one.got.slice(0, 300), two.got.slice(0, 300), other.slice(0, 300)]);
    if (Math.max(one.stuck, two.stuck) > LIMIT.stuck) say(`  목표(${LIMIT.stuck}ms)를 넘게 서버를 붙들었다`);
  }
  await team.stop();
}

/** 광고처럼 쉬지 않고 움직이는 다른 출처 프레임이 많은 화면을 새 탭으로 되풀이해 연다. 여는 순간의 경합이라 한 번으로는 보이지 않는다. */
async function ads(): Promise<void> {
  const { team, use } = fresh("ads", { limits: { freezeMs: 700 } }), times = Number(arg("times") ?? 16), all = (text: string) => text.includes("기사 글 77번") && [0, 1, 2, 3, 4, 5].every(n => text.includes(`광고 ${n}`));
  const detach = () => (team as unknown as { detach(seat: unknown): Promise<void>; seats: Map<string, unknown> }).detach((team as unknown as { seats: Map<string, unknown> }).seats.get("ads"));
  const ways: [string, () => Promise<string>][] = [
    ["새 탭에서 열기", async () => { await team.clear(); return use({ action: "open", url: `${base}/ads` }); }],
    ["얼었다 깨어 읽기", async () => { await Bun.sleep(1_200); return use({ action: "read", from: 0 }); }],
    ["데몬이 꺼진 뒤 다시 붙어 읽기", async () => { await detach(); return use({ action: "read", from: 0 }); }],
    ["같은 탭에서 다시 열기", () => use({ action: "open", url: `${base}/ads` })],
    ["새 창으로 열기(보통 화면을 연 뒤 누르기까지)", async () => { const page = await use({ action: "open", url: `${base}/ads-window` }); await use({ action: "click", n: refAt(page, "광고 많은 새 창", /\[(e\d+)\]/g) }); return use({ action: "read", from: 0 }); }],
  ];
  const took = ways.map((): number[] => []), bad = ways.map((): string[] => []);
  for (let i = 0; i < times; i++) for (const [k, [, way]] of ways.entries()) { const at = performance.now(), text = await way().catch(error => `안 됨: ${(error as Error).message}`); took[k]!.push(Math.round(performance.now() - at)); if (!all(text)) bad[k]!.push(text.slice(-160)); }
  for (const [k, [name]] of ways.entries()) check(`광고 프레임 여섯, ${name} ${times}번: 늘 열리고 프레임 안까지 읽힌다(가운데 ${middle(took[k]!)}ms, 가장 긴 것 ${Math.max(...took[k]!)}ms)`, !bad[k]!.length && Math.max(...took[k]!) < 10_000, [bad[k]!.length, bad[k]!.slice(0, 2)]);
  await team.stop();
}

/** 메모리와 얼린 탭의 CPU. 메모리는 목표일 뿐이라 넘어도 실패로 치지 않고 적는다. */
async function weight(): Promise<void> {
  let busy = true; // 메모리는 턴이 모두 끝나야 돌려받는다.
  await cold(); const { team, use } = fresh("w", { busy: () => busy }), pages = ["/news", "/table", "/doc", "/form", "/enter", "/frames"], far = (i: number) => site.far.replace("login.", `w${i}.`);
  say("\n| 탭 | 프로세스 | 메모리 | 갈래(MB) |\n|---|---|---|---|");
  const at: Record<number, number> = {};
  for (const [i, path] of pages.entries()) { await use({ action: "open", url: far(i) + path }, `w${i}`); if (![1, 3, 6].includes(i + 1)) continue; await Bun.sleep(1_500); const now = await footprint(); at[i + 1] = now.mb; say(`| ${i + 1} | ${now.count} | ${now.mb}MB | ${now.kinds} |`); }
  say(`탭 하나 ${at[1]}MB(목표 300), 하나 더마다 ${Math.round((at[6]! - at[1]!) / 5)}MB(목표 200)`);
  busy = false; await Bun.sleep(17_000); const frozen = await footprint(); say(`여섯을 모두 얼린 뒤 ${frozen.mb}MB (${frozen.kinds})`);
  check("얼린 탭 여섯: 60초 동안 CPU 1초 안쪽", await cpuFor(60_000).then(sec => { say(`얼린 탭 여섯, 60초 동안 CPU ${sec.toFixed(2)}초`); return sec < 1; }));
  busy = true; await team.clear(); await Bun.sleep(500);
  const moving = await use({ action: "open", url: `${base}/ads` }, "w0"), awake = await cpuFor(8_000); await Bun.sleep(9_500); const asleep = await cpuFor(60_000);
  check(`움직이는 화면: 깨어 있을 때 8초에 CPU ${awake.toFixed(1)}초, 얼린 뒤 60초에 ${asleep.toFixed(2)}초(1초 안쪽)`, moving.includes("기사 글 77번") && awake > 0.2 && asleep < 1);
  for (let i = 0; i < 30; i++) await use({ action: "open", url: base + pages[i % pages.length]! }, "w0");
  await Bun.sleep(1_500); const long = await footprint(); busy = false; await Bun.sleep(17_000); const after = await footprint(); say(`한 탭에서 화면 30개를 연 뒤 ${long.mb}MB (${long.kinds}), 쉬어서 얼린 뒤 ${after.mb}MB (${after.kinds}). 목표 600`);
  await team.stop();
}

/** 턴이 끝나고 시간이 지나면 브라우저도 데몬도 남지 않는다. 시간만 짧게 줄여 본다. */
async function rest(): Promise<void> {
  const daemons: AgentDaemon[] = [], small = new OwnBrowser({ home, explicit, allowLocal: true, install: { created: () => {} }, limits: { restMs: 1_000 } }); let busy = true;
  await cold();
  const team = new BrowserTeam({ browser: small, agent, sessionKey: () => "1", busy: () => busy, tell: () => {}, limits: { daemonMs: 1_000, tabMs: 1_000 }, start: async (bin, dir, to) => { const one = await AgentDaemon.start(bin, dir, to); daemons.push(one); return one; } });
  check("쉬기: 만들기만 해서는 아무것도 켜지 않는다", (await ours()).length === 0);
  await team.run({ id: "a", cwd: work }, { action: "open", url: `${base}/like` }); await Bun.sleep(17_000);
  check("쉬기: 턴이 이어지는 동안에는 끄지 않는다", (await ours()).length > 0 && daemons.some(d => !d.closed));
  busy = false; const at = Date.now(); while (((await ours()).length || daemons.some(d => !d.closed)) && Date.now() - at < 60_000) await Bun.sleep(500);
  check(`쉬기: 턴이 끝나고 쉬면 프로세스 0개(${Math.round((Date.now() - at) / 1_000)}초, 운영에서는 데몬 ${TEAM_LIMITS.daemonMs / 60_000}분·탭 ${TEAM_LIMITS.tabMs / 60_000}분·브라우저 ${BROWSER_LIMITS.restMs / 60_000}분 뒤)`, (await ours()).length === 0 && daemons.every(d => d.closed), [(await ours()).length]);
  await team.stop(); await small.close();
}

async function tasks(): Promise<void> {
  const times = Number(arg("times") ?? 3), only = arg("only"), tasks = TASKS.filter(([name]) => !only || name.includes(only));
  const ours: Score[][] = [], plain: Score[][] = [];
  for (let i = 0; i < times; i++) { plain.push(await round("plain", tasks)); ours.push(await round("ours", tasks)); }
  const a = merge(plain), b = merge(ours);
  say("\n| 과제 | 기준선 | 우리 것 |\n|---|---|---|");
  tasks.forEach(([name], i) => say(`| ${name} | ${a[i]!.ok ? "됨" : "안 됨"} ${a[i]!.ms}ms 부름 ${a[i]!.calls} ${a[i]!.chars.toLocaleString("en-US")}자 | ${b[i]!.ok ? "됨" : "안 됨"} ${b[i]!.ms}ms 부름 ${b[i]!.calls} ${b[i]!.chars.toLocaleString("en-US")}자 |`));
  say(`| 합 | ${sum(a, "ok")}개 ${sum(a, "ms")}ms 부름 ${sum(a, "calls")} ${sum(a, "chars").toLocaleString("en-US")}자 | ${sum(b, "ok")}개 ${sum(b, "ms")}ms 부름 ${sum(b, "calls")} ${sum(b, "chars").toLocaleString("en-US")}자 |`);
  check("해낸 수가 같거나 많다", sum(b, "ok") >= sum(a, "ok") && sum(b, "ok") === tasks.length, [sum(a, "ok"), sum(b, "ok")]);
  // 기준선의 답 하나가 Claude Code 의 MCP 한도(25,000토큰, 넉넉히 10만 자)를 넘으면 실제로는 한 번에 받지 못한다. 그만큼 더 부르는 것으로 친다.
  const real = a.map((one, i) => one.calls + Math.max(0, Math.ceil(Math.max(...plain.map(r => r[i]!.longest)) / 100_000) - 1));
  check("부른 횟수가 같거나 적다(과제마다)", b.every((one, i) => one.calls <= real[i]!), b.map((one, i) => [tasks[i]![0], real[i], one.calls]).filter(x => Number(x[2]) > Number(x[1])));
  check("글자 수가 준다(합)", sum(b, "chars") < sum(a, "chars") * 0.6, [sum(a, "chars"), sum(b, "chars")]);
  // AI 가 도구를 한 번 부를 때마다 생각하는 시간이 든다. 가장 짧게 1초로 친다(진짜 AI 로 잰 것은 더 길다).
  const whole = (all: Score[], calls: number[]) => all.map((one, i) => one.ms + calls[i]! * 1_000), slow = whole(b, b.map(one => one.calls)), base0 = whole(a, real);
  say(`부름마다 AI 1초를 더하면: 기준선 ${base0.reduce((x, y) => x + y)}ms, 우리 것 ${slow.reduce((x, y) => x + y)}ms`);
  check("걸린 시간의 합과 가운데 값이 같거나 짧다(부름마다 AI 1초)", slow.reduce((x, y) => x + y) <= base0.reduce((x, y) => x + y) && middle(slow) <= middle(base0), [base0, slow]);
  for (const [i, ms] of slow.entries()) if (ms > base0[i]!) say(`  더 걸린 과제: ${tasks[i]![0]} ${base0[i]}ms → ${ms}ms`);
  if (process.argv.includes("--off")) for (const key of ["delta"] as const) { const runs: Score[][] = []; for (let i = 0; i < times; i++) runs.push(await round("ours", tasks, { [key]: true })); const c = merge(runs); say(`${key} 를 끄면: ${sum(c, "ok")}개 ${sum(c, "ms")}ms 부름 ${sum(c, "calls")} ${sum(c, "chars").toLocaleString("en-US")}자 (켠 것 ${sum(b, "ms")}ms ${sum(b, "chars").toLocaleString("en-US")}자)`); }
}
const PARTS = { facts, chars, opens, tasks, huge, ads, weight, rest, server: () => serverIdle(explicit!, agentPath!, say, check, Number(arg("seconds") ?? 60)) };
try {
  say(`부하 ${load()}`);
  for (const name of (arg("part") ?? Object.keys(PARTS).join(",")).split(",") as (keyof typeof PARTS)[]) await PARTS[name]();
} finally {
  await browser.close(); site.stop();
  const left = (await ownBrowsers(systemProcesses, [browser.install.current()!.root], profile)).length; check("끝: 남은 브라우저가 없다", left === 0, left);
  rmSync(join(tmpdir(), `iamceo-ab-${new Bun.CryptoHasher("sha256").update(browser.dir).digest("hex").slice(0, 12)}`), { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true });
}
say(`${failed ? `실패 ${failed}개` : "모두 통과"} (부하 ${load()})`);
process.exit(failed ? 1 : 0);
