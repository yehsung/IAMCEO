// AI 팀의 browser 도구가 아끼면서도 빠뜨리거나 느려지지 않는지 재고, 합격선을 넘으면 실패한다. 견주는 기준선은 아무것도 줄이지 않은 agent-browser(동작마다 전체 snapshot)다.
//   IAMCEO_BROWSER_PATH=… IAMCEO_AGENT_BROWSER_PATH=… bun scripts/browser-budget.ts [--times=3] [--off]   (--off 는 최적화를 하나씩 꺼서도 잰다)
// 사이트는 127.0.0.1 의 가짜(scripts/browser-site.ts), 홈은 임시 폴더다. 시간은 바쁜 Mac 에서 크게 흔들리므로 기준선과 번갈아 재어 가운데 값끼리만 견준다.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserToolArgs } from "../shared/types.ts";
import { systemProcesses } from "../server/process-tree.ts";
import { AgentDaemon, AgentInstall } from "../server/site-browser/agent.ts";
import { OwnBrowser } from "../server/site-browser/browser.ts";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import { BrowserTeam, type TeamPort } from "../server/site-browser/team.ts";
import { browserSite, FACTS, FEED, PAGES, ROWS } from "./browser-site.ts";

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
/** 줄이지 않은 agent-browser: 동작 하나에 부름 하나, 그 뒤 전체 snapshot 에 부름 하나. */
class Plain implements Hand {
  calls = 0; chars = 0; longest = 0; private page = "";
  constructor(private readonly daemon: AgentDaemon, private readonly id: string) {}
  private async use(command: Record<string, unknown>): Promise<any> { this.calls++; browser.bridge.link(this.id)!.begin(false); const reply = await this.daemon.call(command); if (!reply.success) throw new Error(reply.error); return reply.data; }
  private async look(): Promise<string> { const text = String((await this.use({ action: "snapshot" })).snapshot); this.chars += text.length; this.longest = Math.max(this.longest, text.length); return this.page = text; }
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
/** 겹쳐 세지 않은 메모리(MB). */
const footprint = async () => { const pids = (await ownBrowsers(systemProcesses, [browser.install.current()!.root], profile)).map(p => p.pid); return { count: pids.length, mb: pids.reduce((n, pid) => { const m = /phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)/i.exec(Bun.spawnSync(["/usr/bin/footprint", "-p", String(pid)]).stdout.toString()) ?? /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/i.exec(Bun.spawnSync(["/usr/bin/footprint", "-p", String(pid)]).stdout.toString()); return n + (m ? Number(m[1]) * ({ KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>)[m[2]!.toUpperCase()]! : 0); }, 0) }; };
const cpuTime = async () => { const pids = (await ownBrowsers(systemProcesses, [browser.install.current()!.root], profile)).map(p => p.pid); return new Map(Bun.spawnSync(["/bin/ps", "-o", "pid=,time=", "-p", pids.join(",")]).stdout.toString().trim().split("\n").map(line => { const [pid = "", t = ""] = line.trim().split(/\s+/), [m = "0", sec = "0"] = t.split(":"); return [pid, Number(m) * 60 + Number(sec)] as const; })); };
try {
  const times = Number(arg("times") ?? 3), only = arg("only"), tasks = TASKS.filter(([name]) => !only || name.includes(only));
  say(`부하 ${load()}`);
  const ours: Score[][] = [], plain: Score[][] = [];
  for (let i = 0; i < times; i++) { plain.push(await round("plain", tasks)); ours.push(await round("ours", tasks)); }
  const a = merge(plain), b = merge(ours);
  say("| 과제 | 기준선 | 우리 것 |\n|---|---|---|");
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
  if (!only) {
    // 아주 긴 문서(칸 3만 개): 12초를 넘기면 구역으로 나누어 읽어야 한다(설계 16장).
    { const cwd = join(work, "huge"), team = new BrowserTeam({ browser, agent, sessionKey: () => "1", busy: () => true, tell: () => {} }); mkdirSync(cwd, { recursive: true }); const at = performance.now(), got = await team.run({ id: "huge", cwd }, { action: "open", url: `${base}/huge` }), ms = Math.round(performance.now() - at), t2 = performance.now(), found = await team.run({ id: "huge", cwd }, { action: "read", find: "마지막 줄 777" }), ms2 = Math.round(performance.now() - t2); check(`아주 긴 문서: 열기 ${ms}ms, 찾기 ${ms2}ms, ${/전체 ([\d,]+)자/.exec(got.text)?.[1] ?? "?"}자`, !got.isError && found.text.includes("마지막 줄 777"), [got.text.slice(0, 300), found.text.slice(0, 300)]); await team.clear(); }
    // 무게. 목표일 뿐이라 넘어도 실패로 치지 않고 적는다.
    const cwd = join(work, "w"), team = new BrowserTeam({ browser, agent, sessionKey: () => "1", busy: () => true, tell: () => {} }); mkdirSync(cwd, { recursive: true });
    await team.run({ id: "w1", cwd }, { action: "open", url: `${base}/news` }); await Bun.sleep(1_000); const one = await footprint();
    await team.run({ id: "w2", cwd }, { action: "open", url: `${base}/table` }); await Bun.sleep(1_000); const two = await footprint();
    await Bun.sleep(17_000); const before = await cpuTime(); await Bun.sleep(30_000); const after = await cpuTime();
    say(`무게: 탭 하나 프로세스 ${one.count}개 ${Math.round(one.mb)}MB(목표 600), 하나 더 ${Math.round(two.mb - one.mb)}MB(목표 200), 얼린 채 30초 동안 CPU ${[...after].reduce((n, [pid, t]) => n + t - (before.get(pid) ?? 0), 0).toFixed(2)}초(목표 0.5)`);
    await team.stop();
  }
} finally {
  await browser.close(); site.stop();
  const left = (await ownBrowsers(systemProcesses, [browser.install.current()!.root], profile)).length; check("끝: 남은 브라우저가 없다", left === 0, left);
  rmSync(join(tmpdir(), `iamceo-ab-${new Bun.CryptoHasher("sha256").update(browser.dir).digest("hex").slice(0, 12)}`), { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true });
}
say(`${failed ? `실패 ${failed}개` : "모두 통과"} (부하 ${load()})`);
process.exit(failed ? 1 : 0);
