// browser 도구가 진짜 https 사이트에서 끝까지 해내는지, Claude 말고 다른 AI 도 이 도구를 잘 쓰는지 본다. 자동 시험(check.sh)에는 들어 있지 않다(사이트가 바뀌면 답도 바뀐다).
//   IAMCEO_BROWSER_PATH=… IAMCEO_AGENT_BROWSER_PATH=… bun scripts/browser-real-sites.ts [--only=<글>]           과제를 스크립트로 푼다
//   … --ai=claude|gemini|codex [--only=<글>] [--model=<이름>]                                                    같은 과제를 진짜 AI 가 푼다
//   … --slow=claude|gemini|codex                                                                               60초 넘는 부름을 AI 가 먼저 끊지 않는지(가짜 사이트)
//   … --look=<주소> [--args=<JSON>]                                                                             한 화면만 열어 본다
//   … --sizes=claude|gemini [--list=9000a,3500가]                                                               그 길이의 답을 AI 의 CLI 가 그대로 보여 주는지(사이트를 열지 않는다)
//   … --slow-tool=1                                                                                            위 느린 부름의 시간을 AI 없이 잰다
//   --log=<폴더> 를 주면 부름마다 인자와 답을 파일로 남긴다.
// 로그인하지 않고, 쓰거나 신청하지 않는다. 사이트마다 화면을 몇 번만 연다. 사람 확인이나 막기를 만나면 막혔다고 적고 돌아가지 않는다.
// 홈과 프로필은 임시 폴더다. AI 에게는 진짜 MCP 다리(bin/mcp-bridge.ts)를 거쳐 browser 도구를 준다. 정답은 브라우저를 거치지 않고 따로 받는다.
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { z } from "zod";
import { mcpBridgeCommand } from "../server/orchestrator.ts";
import { BROWSER_DESCRIPTION, BrowserSchema } from "../server/agent-tools.ts";
import { systemProcesses } from "../server/process-tree.ts";
import { geminiSettings, writeGeminiInjectDir } from "../server/runner/gemini-inject.ts";
import { AgentInstall } from "../server/site-browser/agent.ts";
import { OwnBrowser } from "../server/site-browser/browser.ts";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import { BrowserTeam } from "../server/site-browser/team.ts";
import type { BrowserToolArgs } from "../shared/types.ts";

const arg = (name: string): string | undefined => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const explicit = process.env.IAMCEO_BROWSER_PATH, agentPath = process.env.IAMCEO_AGENT_BROWSER_PATH, only = arg("only"), log = arg("log"), slow = arg("slow"), sizes = arg("sizes"), ai = arg("ai") ?? slow ?? sizes, look = arg("look");
if (!explicit || !agentPath) { console.log("IAMCEO_BROWSER_PATH 와 IAMCEO_AGENT_BROWSER_PATH 로 실행 파일을 주세요"); process.exit(2); }
if (log) mkdirSync(log, { recursive: true });

// ---- 정답을 따로 받는 길 ----
const get = async (url: string, init?: RequestInit): Promise<string> => { const r = await fetch(url, { ...init, headers: { "User-Agent": "Mozilla/5.0", ...init?.headers }, signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`정답 자료 ${r.status}`); return r.text(); };
const unhtml = (text: string): string => text.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&middot;/g, "·").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** 띄어쓰기와 따옴표, 괄호 모양의 차이는 보지 않는다(울타리 때문에 [ 를 ( 로 바꾼다). */
const flat = (text: string): string => text.normalize("NFC").replace(/\[e\d+\]/g, "").replace(/[\s"'“”‘’`]/g, "").replaceAll("[", "(").replaceAll("]", ")").toLowerCase();

interface Task {
  id: string; kind: string; korean: boolean;
  /** AI 에게 시킬 말. */
  ask?: string;
  /** 정답 조각들. */
  truth(): Promise<string[]>;
  /** 스크립트로 풀 때의 부름. 한 번의 답을 보고 다음 부름을 정한다. */
  play(use: (args: BrowserToolArgs) => Promise<string>, whole: (first: string) => Promise<string>): Promise<string>;
  /** AI 의 답이 맞는가. 없으면 정답 조각이 모두 들어 있는가로 본다. */
  good?(out: string, facts: string[]): boolean;
}
/** 화면의 글에서 이 이름이 붙은 번호. */
const at = (text: string, name: string): string => { const line = text.split("\n").find(l => l.includes(name) && /\[e\d+\]/.test(l)) ?? "", refs = [...line.slice(0, line.indexOf(name)).matchAll(/\[(e\d+)\]/g)]; return refs.at(-1)?.[1] ?? /\[(e\d+)\]/.exec(line)?.[1] ?? ""; };
/** 위키의 각주 번호는 셈에서 뺀다. */
const bare = (text: string): string => text.replace(/\((?:\d+|주해?\d+|내용주\d+)\)/g, "");
const TEXT = (rows: string[]): string[] => rows.map(unhtml).filter(row => row.length > 5);
/** ko 위키의 글(브라우저를 거치지 않음)을 줄마다. */
const wiki = async (host: string, title: string): Promise<string[]> => {
  const got = JSON.parse(await get(`https://${host}/w/api.php?action=query&prop=extracts&explaintext=1&format=json&titles=${encodeURIComponent(title)}`)) as { query: { pages: Record<string, { extract: string }> } };
  return Object.values(got.query.pages)[0]!.extract.split("\n").map(line => line.trim()).filter(line => line.length > 12 && !line.startsWith("=") && !/displaystyle/.test(line));
};
const read = { action: "read" } as const;
const TASKS: Task[] = [
  { id: "bok", kind: "공공기관, 표", korean: true,
    ask: "한국은행 기준금리 추이 화면(https://www.bok.or.kr/portal/singl/baseRate/list.do?dataSeCd=01&menuNo=200643)에서 2026년에 기준금리가 바뀐 날과 그때의 금리를 모두, 그리고 표에서 금리가 가장 낮았던 때(날짜와 금리)를 알려 줘.",
    truth: async () => { const html = await get("https://www.bok.or.kr/portal/singl/baseRate/list.do?dataSeCd=01&menuNo=200643"), body = html.slice(html.indexOf("<tbody"), html.indexOf("</tbody")); return [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(r => [...r[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => unhtml(c[1]!)).join(" | ")); },
    play: async (use, whole) => whole(await use({ action: "open", url: "https://www.bok.or.kr/portal/singl/baseRate/list.do?dataSeCd=01&menuNo=200643" })),
    good: (out, facts) => facts.filter(f => f.startsWith("2026")).every(f => { const [, day, rate] = f.split(" | ") as [string, string, string], [m, d] = day.match(/\d+/g)!.map(Number); return new RegExp(`0?${m}\\s*[월./-]\\s*0?${d}`).test(out) && out.includes(rate.replace(/0$/, "")); }) && /2020/.test(out) && /0\.50?/.test(out) },
  { id: "kma", kind: "날씨, 긴 표", korean: true,
    ask: "기상청 도시별관측(https://www.weather.go.kr/w/weather/land/city-obs.do) 표에서 서울, 부산, 제주의 현재기온과 습도를 알려 주고, 표에 있는 도시 가운데 현재기온이 가장 낮은 곳과 그 기온을 알려 줘. 지도에 뜬 작은 관측소는 빼고 표만 본다.",
    truth: async () => { const html = await get("https://www.weather.go.kr/w/weather/land/city-obs.do"); return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(r => [...r[1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(c => unhtml(c[1]!))).filter(c => c.length > 12 && /^-?\d/.test(c[5] ?? "")).map(c => `${c[0]} | ${c.slice(1, 11).join(" | ")}`); },
    play: async (use, whole) => whole(await use({ action: "open", url: "https://www.weather.go.kr/w/weather/land/city-obs.do" })),
    good: (out, facts) => { const row = (name: string) => facts.find(f => f.startsWith(`${name} |`))?.split(" | ") ?? [], low = facts.map(f => f.split(" | ")).sort((a, b) => Number(a[5]) - Number(b[5]))[0]!; return ["서울", "부산", "제주"].every(name => out.includes(row(name)[5]!) && out.includes(row(name)[10]!)) && out.includes(low[0]!) && out.includes(low[5]!); } },
  { id: "yna", kind: "뉴스", korean: true,
    truth: async () => TEXT([...(await get("https://www.yna.co.kr/news")).matchAll(/<span class="title01">([\s\S]*?)<\/span>/g)].map(m => m[1]!)).slice(0, 25),
    play: async (use, whole) => whole(await use({ action: "open", url: "https://www.yna.co.kr/news" })) },
  { id: "danawa", kind: "쇼핑 검색", korean: true,
    truth: async () => [], // curl 은 막혀 있다. 화면 사진과 눈으로 견준다.
    play: async (use) => { const t = await use({ action: "open", url: "https://search.danawa.com/dsearch.php?query=%EA%B8%B0%EA%B3%84%EC%8B%9D+%ED%82%A4%EB%B3%B4%EB%93%9C", find: "낮은가격순" }), c = await use({ action: "click", n: at(t, "낮은가격순") }); const s = await use({ action: "shot" }), path = /화면 사진: (.+?) \(보이는/.exec(s)?.[1]; if (path && statSync(join(cwdOf("tool"), path)).size < 8_000) throw new Error("사진이 비어 있다(내려간 화면에서 엉뚱한 자리를 찍음)"); return `${t}\n${c}\n${s}`; } },
  { id: "halla", kind: "백과", korean: true,
    truth: () => wiki("ko.wikipedia.org", "한라산"),
    play: async (use, whole) => whole(await use({ action: "open", url: "https://ko.wikipedia.org/wiki/%ED%95%9C%EB%9D%BC%EC%82%B0" })) },
  { id: "korea", kind: "백과, 아주 긴 글", korean: true,
    truth: () => wiki("ko.wikipedia.org", "대한민국"),
    play: async (use, whole) => whole(await use({ action: "open", url: "https://ko.wikipedia.org/wiki/%EB%8C%80%ED%95%9C%EB%AF%BC%EA%B5%AD" })) },
  { id: "law", kind: "공공기관, 긴 법령", korean: true,
    truth: async () => ["대통령이 궐위된 때 또는 대통령 당선자가 사망하거나 판결 기타의 사유로 그 자격을 상실한 때에는 60일 이내에 후임자를 선거한다", "국무위원은 국무총리의 제청으로 대통령이 임명한다", "헌법개정은 국회재적의원 과반수 또는 대통령의 발의로 제안된다", "대통령의 임기연장 또는 중임변경을 위한 헌법개정은 그 헌법개정 제안 당시의 대통령에 대하여는 효력이 없다", "국회는 헌법개정안이 공고된 날로부터 60일 이내에 의결하여야 하며, 국회의 의결은 재적의원 3분의 2 이상의 찬성을 얻어야 한다", ...Array.from({ length: 130 }, (_, i) => `제${i + 1}조`)],
    play: async (use, whole) => whole(await use({ action: "open", url: "https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EB%8C%80%ED%95%9C%EB%AF%BC%EA%B5%AD%ED%97%8C%EB%B2%95" })) },
  { id: "nblog", kind: "프레임 속 블로그", korean: true,
    truth: async () => TEXT([...(await get("https://blog.naver.com/PostView.naver?blogId=naverofficial&logNo=224525355350")).matchAll(/<p class="se-text-paragraph[\s\S]*?<\/p>/g)].map(m => m[0])),
    play: async (use, whole) => whole(await use({ action: "open", url: "https://blog.naver.com/naverofficial/224525355350" })) },
  { id: "kmap", kind: "지도 검색", korean: true,
    ask: "카카오맵(https://map.kakao.com/)을 열어 검색 칸에 서울시립미술관 서소문본관을 쳐서 찾고, 도로명 주소와 금요일 영업시간을 알려 줘. 이어서 같은 칸에서 서울특별시청을 찾아 도로명 주소도 알려 줘.",
    good: out => /덕수궁길\s*61/.test(out) && /세종대로\s*110/.test(out) && /10:00/.test(out) && /21:00/.test(out),
    truth: async () => ["서울특별시청", "서울 중구 세종대로 110"],
    play: async (use) => { const t = await use({ action: "open", url: "https://map.kakao.com/" }), n = at(t, '칸 "지도 검색"'); return `${t}\n${await use({ action: "type", n, text: "서울시청", enter: true })}\n${await use(read)}`; } },
  { id: "velog", kind: "끝없는 목록(많은 카드)", korean: true,
    truth: async () => [],
    play: async (use) => `${await use({ action: "open", url: "https://velog.io/trending/week" })}\n${await use({ action: "read", all: true, save: true })}` },
  { id: "namu", kind: "백과(막는 사이트로 알려짐)", korean: true,
    truth: async () => ["한라산", "백록담"],
    play: async (use) => use({ action: "open", url: "https://namu.wiki/w/%ED%95%9C%EB%9D%BC%EC%82%B0", find: "백록담" }) },
  { id: "mdn", kind: "개발 문서", korean: false,
    truth: async () => { const html = await get("https://developer.mozilla.org/ko/docs/Web/JavaScript/Reference/Global_Objects/Array/flat"), main = html.slice(html.indexOf("<main"), html.indexOf("</main")); return TEXT([...main.matchAll(/<p>([\s\S]*?)<\/p>|<pre[^>]*>([\s\S]*?)<\/pre>/g)].map(m => m[1] ?? m[2]!)).filter(f => !/^\.button|well established|Enable JavaScript|expected output/.test(f)); }, // 화면에서 접히거나 고치는 칸에 들어가 모양이 다른 넷은 뺀다
    play: async (use, whole) => whole(await use({ action: "open", url: "https://developer.mozilla.org/ko/docs/Web/JavaScript/Reference/Global_Objects/Array/flat" })) },
  { id: "quotes", kind: "끝없이 이어지는 목록", korean: false,
    ask: "https://quotes.toscrape.com/scroll 은 내리면 명언이 계속 더 나오는 화면이야. 끝까지 모아서 명언이 모두 몇 개인지, 그 가운데 Albert Einstein 의 것이 몇 개인지 알려 줘. 마지막 줄에 '모두 N개, 아인슈타인 M개' 꼴로.",
    truth: async () => { const out: string[] = []; for (let page = 1; page <= 10; page++) out.push(...(JSON.parse(await get(`https://quotes.toscrape.com/api/quotes?page=${page}`)) as { quotes: { text: string; author: { name: string } }[] }).quotes.map(q => `${q.text} by ${q.author.name}`)); return out; },
    play: async (use) => { await use({ action: "open", url: "https://quotes.toscrape.com/scroll" }); const said = await use({ action: "read", all: true, save: true }), path = /저장함: (.+?) \(/.exec(said)?.[1]; return path ? readFileSync(join(cwdOf("tool"), path), "utf8") : said; },
    good: (out, facts) => { const n = facts.filter(f => f.endsWith("by Albert Einstein")).length, last = out.trim().split("\n").at(-1)!; return last.includes(`${facts.length}개`) && last.includes(`${n}개`); } },
  { id: "java", kind: "프레임을 쓰는 옛 사이트", korean: false,
    ask: "https://docs.oracle.com/javase/7/docs/api/ 는 화면이 프레임 셋으로 나뉜 옛 문서야. 왼쪽 위 프레임의 패키지 목록에서 java.util.zip 을 눌러 왼쪽 아래 프레임에 나오는 것 가운데 Classes 의 이름을 모두 적고 몇 개인지 알려 줘. 그 다음 CRC32 를 눌러 오른쪽 프레임에 나온 문서에서 이 클래스가 'Since' 나 'See Also' 에 무엇이라고 적혀 있는지도 알려 줘.",
    truth: async () => { const text = await get("https://docs.oracle.com/javase/7/docs/api/java/util/zip/package-frame.html"), part = text.slice(text.indexOf('title="Classes"'), text.indexOf('title="Exceptions"')); return [...part.matchAll(/<li><a[^>]*>([\s\S]*?)<\/a>/g)].map(m => unhtml(m[1]!)); },
    play: async (use, whole) => { const t = await whole(await use({ action: "open", url: "https://docs.oracle.com/javase/7/docs/api/" })), c = await use({ action: "click", n: at(t, "java.util.zip") }); return whole(c); },
    good: (out, facts) => facts.every(f => out.includes(f)) && out.includes(String(facts.length)) && /Checksum/.test(out) },
  { id: "github", kind: "개발 사이트", korean: false,
    truth: async () => { const { tag_name, name } = JSON.parse(await get("https://api.github.com/repos/oven-sh/bun/releases/latest")) as { tag_name: string; name: string }; return [name, `Tag ${tag_name}`]; },
    play: async (use, whole) => whole(await use({ action: "open", url: "https://github.com/oven-sh/bun/releases" })) },
  { id: "pdf", kind: "PDF", korean: false,
    ask: "https://arxiv.org/pdf/1706.03762 논문을 받아서, 표 2(Table 2)에서 Transformer (big) 모델의 EN-DE BLEU 점수와 학습에 든 시간(P100 GPU 여덟 대로 며칠인지)을 알려 줘.",
    truth: async () => [new Bun.CryptoHasher("sha256").update(await (await fetch("https://arxiv.org/pdf/1706.03762", { signal: AbortSignal.timeout(30_000) })).arrayBuffer()).digest("hex")],
    play: async (use) => { const said = await use({ action: "open", url: "https://arxiv.org/pdf/1706.03762" }), path = /내려받음: (.+?) \(/.exec(said)?.[1]; return path ? `${said}\n${new Bun.CryptoHasher("sha256").update(readFileSync(join(cwdOf("tool"), path))).digest("hex")}` : said; },
    good: out => out.includes("28.4") && /3\.5/.test(out) },
];
const picked = TASKS.filter(t => !only || only.split(",").includes(t.id));

// ---- 띄우기 ----
const local = !!slow || arg("slow-tool") !== undefined, home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-real-home-"))), work = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-real-work-")));
const browser = new OwnBrowser({ home, explicit, allowLocal: local, install: { created: () => {} } }), agent = new AgentInstall({ dir: browser.dir, explicit: agentPath });
let turn = 0;
const team = new BrowserTeam({ browser, agent, sessionKey: () => String(turn), busy: () => true, tell: () => {} });
const say = console.log;
console.log = (...args: unknown[]) => { if (!String(args[0]).startsWith("[browser] ")) say(...args); };
const load = (): string => Bun.spawnSync(["/usr/sbin/sysctl", "-n", "vm.loadavg"]).stdout.toString().trim();
const cwdOf = (id: string): string => { const cwd = join(work, id); mkdirSync(cwd, { recursive: true }); return cwd; };
interface Used { args: unknown; ms: number; chars: number; error: boolean; text: string }
let used: Used[] = [];
const note = (name: string, one: Used): void => { used.push(one); if (log) appendFileSync(join(log, `${name}.log`), `\n>>> ${JSON.stringify(one.args)} (${one.ms}ms, ${one.chars}자${one.error ? ", 오류" : ""})\n${one.text}\n`); };
const run = async (id: string, args: BrowserToolArgs, signal?: AbortSignal): Promise<{ text: string; isError?: boolean }> => {
  const started = performance.now(), out = await team.run({ id, cwd: cwdOf(id) }, args, signal);
  note(id, { args, ms: Math.round(performance.now() - started), chars: out.text.length, error: !!out.isError, text: out.text });
  if (log) for (const [, path] of out.text.matchAll(/(?:화면 사진|저장함): (.+?) \((?:보이는|[\d,]+줄)/g)) copyFileSync(join(cwdOf(id), path!), join(log, `${id}-${used.length}-${basename(path!)}`));
  return out;
};
const alive = async (): Promise<number> => (await ownBrowsers(systemProcesses, [join(home, "browser"), browser.install.current()?.root ?? "/x"], join(home, "browser/profile"))).length;
/** 첫 화면의 끝에 붙은 말(빠졌을 수 있는 것). */
const siteSaid = (all: readonly Used[]): string => (/\[웹 화면 끝\](.*)/.exec(all[0]?.text ?? "")?.[1] ?? "").trim().slice(0, 160).replaceAll("|", "/");

// ---- 진짜 AI ----
/** 서버가 하는 두 가지(도구 목록과 부름)만 흉내 낸다. 도구의 모양과 오류 글은 진짜 것이다(agent-tools.ts). */
let aiId = "ai", sleepMs = 0;
const cutBy: string[] = [];
const { $schema: _, ...inputSchema } = z.toJSONSchema(BrowserSchema) as Record<string, unknown>;
const LOGIN = { name: "site_login", description: "브라우저로 일하다 로그인 화면에서 막혔을 때 대표에게 로그인 카드를 올린다. 부르고 나면 턴을 끝낸다.", inputSchema: { type: "object", properties: { login_url: { type: "string" }, return_url: { type: "string" }, reason: { type: "string" } }, required: ["login_url", "reason"], additionalProperties: false } };
const token = crypto.randomUUID();
const server = !ai ? null : Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 255, fetch: async req => {
  if (req.headers.get("authorization") !== `Bearer ${token}`) return Response.json({ error: "x" }, { status: 401 });
  const path = new URL(req.url).pathname;
  if (path === "/agent/tools") return Response.json([{ name: "browser", description: BROWSER_DESCRIPTION, inputSchema }, LOGIN]);
  if (path !== "/agent/tool") return Response.json({ error: "x" }, { status: 404 });
  const { name, args } = await req.json() as { name: string; args: Record<string, unknown> }, started = performance.now();
  req.signal.addEventListener("abort", () => cutBy.push(`${Math.round(performance.now() - started)}ms 에 부른 쪽이 끊음`));
  const refuse = (text: string) => { note(aiId, { args: { name, ...args }, ms: 0, chars: text.length, error: true, text }); return Response.json({ text, isError: true }); };
  if (name === "site_login") return refuse("이 시험에서는 로그인하지 않는다");
  if (name !== "browser") return refuse(`쓸 수 없는 도구입니다: ${name}`);
  const parsed = BrowserSchema.safeParse(args);
  if (!parsed.success) return refuse(`인자가 잘못되었습니다. ${parsed.error.issues.map(i => `${i.path.join(".") || "인자"}: ${i.message}`).join("; ")}`);
  if (sizes) { const one = String(args.find) === "가" ? "가" : "a", n = Number(args.from), text = `${`${one.repeat(49)}\n`.repeat(Math.ceil(n / 50)).slice(0, n - 8)}\nE-${String(n).padStart(6, "0")}`; note(aiId, { args, ms: 0, chars: text.length, error: false, text: "" }); return Response.json({ text }); }
  if (sleepMs) { await Bun.sleep(sleepMs); const text = `기다림 끝. 확인 번호 S-${sleepMs}`; note(aiId, { args, ms: sleepMs, chars: text.length, error: false, text }); return Response.json({ text }); }
  return Response.json(await run(aiId, parsed.data as BrowserToolArgs, req.signal));
} });
/** 부모의 환경을 물려주지 않는다. USER 가 없으면 키체인에 잘못된 항목이 생긴다. */
const cleanEnv = (more: Record<string, string> = {}): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const key of ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "SSH_AUTH_SOCK", "PATH"]) if (process.env[key]) env[key] = process.env[key]!;
  if (!env.HOME || !env.USER) throw new Error("HOME 과 USER 가 있어야 한다");
  return { ...env, ...more };
};
/** agy 는 도구 정의를 서버 이름마다 전역 폴더에 쓴다. 쓰고 있는 이름(iamceo)을 건드리지 않게 따로 짓고 끝나면 지운다. */
const AGY = join(homedir(), ".gemini/antigravity-cli"), AGY_SERVER = `iamceo_sites_${token.slice(0, 8)}`;
const RULES = (): string => ["site-login-own.md", "site-login.md"].map(name => readFileSync(join(import.meta.dir, "../server/roles/parts", name), "utf8")).join("\n") + "\n- 웹은 browser 도구로만 본다. 다른 검색 도구나 명령으로 받지 않는다. 묻지 말고 끝까지 한 뒤 답만 짧게 쓴다.\n";
interface Answer { out: string; sec: number; tokens: number; made: number; tools: string[]; raw: string; model: string }
async function askAi(which: string, prompt: string): Promise<Answer> {
  const dir = join(home, "run", aiId), cwd = cwdOf(aiId), rules = join(dir, "rules.md"), config = join(dir, "mcp.json");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(rules, RULES());
  const bridge = mcpBridgeCommand(dir), env = { IAMCEO_URL: `http://127.0.0.1:${server!.port}`, IAMCEO_TOKEN: token };
  writeFileSync(config, JSON.stringify({ mcpServers: { iamceo: { ...bridge, env } } }), { mode: 0o600 });
  let argv: string[], more: Record<string, string> = {}, model = arg("model") ?? "";
  if (which === "claude") {
    model ||= "sonnet";
    argv = [Bun.which("claude")!, "-p", prompt, "--model", model, "--output-format", "stream-json", "--verbose", "--append-system-prompt-file", rules, "--strict-mcp-config", "--mcp-config", config, "--tools", "Read,Grep", "--allowedTools", "mcp__iamceo,Read,Grep", "--setting-sources", "", "--no-session-persistence"];
  } else if (which === "gemini") {
    model ||= "gemini-4-carbon-medium";
    const injectDir = writeGeminiInjectDir({ memberId: aiId, systemPromptFile: rules, mcpConfigFile: config, cwd, hooks: null, mcpServerName: AGY_SERVER });
    argv = [Bun.which("agy")!, "-p", prompt, "--no-server", "--add-dir", injectDir, "--settings", JSON.stringify(geminiSettings({ cwd, injectDir, permissionMode: "auto", statusLine: null, mcpServerName: AGY_SERVER })), "--model", model, "--output-format", "stream-json"];
    more = { AGY_CLI_HIDE_ACCOUNT_INFO: "1" };
  } else {
    const q = JSON.stringify;
    argv = [Bun.which("codex")!, "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--sandbox", "read-only", ...(model ? ["--model", model] : []), "-c", `developer_instructions=${q(RULES())}`, "-c", `mcp_servers.iamceo.command=${q(bridge.command)}`, "-c", `mcp_servers.iamceo.args=[${bridge.args.map(a => q(a)).join(",")}]`, "-c", 'mcp_servers.iamceo.default_tools_approval_mode="approve"', "-c", "mcp_servers.iamceo.tool_timeout_sec=180", "-c", 'mcp_servers.iamceo.env_vars=["IAMCEO_URL","IAMCEO_TOKEN"]', prompt];
    more = env;
  }
  const started = Date.now(), child = Bun.spawn(argv, { cwd, env: cleanEnv(more), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const stop = setTimeout(() => child.kill(), 420_000), err = new Response(child.stderr).text();
  let raw = "", limited = false;
  const text = new TextDecoder();
  for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) { raw += text.decode(chunk, { stream: true }); if (which === "gemini" && !limited && /RESOURCE_EXHAUSTED|"code":\s*429|\b429\b.{0,40}(?:Too Many|quota)/i.test(raw)) { limited = true; child.kill(); } }
  await child.exited; clearTimeout(stop);
  const said = await err, sec = (Date.now() - started) / 1000;
  if (log) writeFileSync(join(log, `${aiId}.raw.jsonl`), `${raw}\n--- stderr\n${said.slice(0, 4_000)}`);
  if (limited || /RESOURCE_EXHAUSTED|\b429\b/.test(said)) throw new Error("한도(429)에 걸려 멈춘다");
  const lines = raw.split("\n").flatMap(line => { try { return [JSON.parse(line) as any]; } catch { return []; } }), tools: string[] = [];
  let out = "", tokens = 0, made = 0;
  for (const one of lines) {
    for (const part of one?.message?.content ?? []) if (part?.type === "tool_use") tools.push(part.name);
    if (one?.type === "tool_use" || one?.type === "tool_call") tools.push(String(one.name ?? one.tool_name ?? one.tool ?? "?"));
    if (one?.item?.type === "mcp_tool_call" && one.type === "item.completed") tools.push(`${one.item.server}/${one.item.tool}`); else if (one?.item?.type === "command_execution" && one.type === "item.completed") tools.push("command");
    if (one?.item?.type === "agent_message") out = one.item.text;
    if (one?.event === "step_update" && one.step_update?.step_type === "tool" && one.step_update.state !== "ACTIVE") { const t = one.step_update, name = String(t.tool_info?.parameters?.ToolName ?? t.tool_name); tools.push(name === "read_file" && /\/mcp\/iamceo_/.test(String(t.tool_info?.parameters?.Path)) ? "도구 정의 읽기" : name); }
    if (one?.event === "result") { const r = one.result ?? {}; out = String(r.response ?? ""); tokens = (r.usage?.input_tokens ?? 0) + (r.usage?.cache_read_tokens ?? 0); made = r.usage?.output_tokens ?? 0; }
    if (one?.type === "result") out = String(one.result ?? out);
    const u = one?.type === "result" || one?.type === "turn.completed" ? one.usage ?? one.stats : null;
    if (u) { tokens = (u.input_tokens ?? 0) + (which === "claude" ? (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) : 0); made = u.output_tokens ?? 0; }
  }
  return { out: out || said.slice(0, 300), sec, tokens, made, tools, raw, model };
}
async function withAi(): Promise<void> {
  if (sizes) {
    // 답의 길이마다 AI 의 CLI 가 그대로 보여 주는지, 파일로 빼 두는지. 기록(raw)에서 답이 온 모양을 본다.
    aiId = `${sizes}-sizes`; used = [];
    const list = (arg("list") ?? "9000a,10000a,11000a,12000a,3500가,5000가").split(","), a = await askAi(sizes, `browser 도구를 이 인자로 차례로 한 번씩만 불러. 파일을 읽거나 다른 도구를 쓰지 마. ${list.map(x => `{"action":"read","from":${parseInt(x)},"find":"${x.replace(/\d+/, "")}"}`).join(" , ")}. 부름마다 답의 마지막 줄이 보이면 그 글을, 안 보이면 '안 보임'을 적어 줘.`);
    say(`${sizes} ${a.model} 부름 ${used.length}번\n${a.out}`);
    return;
  }
  if (slow) {
    const site = slowSite();
    try {
      for (const [name, ms, prompt, good] of [
        ["진짜 화면(느린 화면 둘, 느린 파일, 끝없는 목록)", 0, `browser 도구를 정확히 이 인자로 한 번만 부르고 다시 부르지 마: {"steps":[{"action":"open","url":"${site.base}/one"},{"action":"open","url":"${site.base}/two"}],"all":true}. 답에 나온 확인 번호를 그대로 적어 줘. 도구가 오류를 주면 그 글을 그대로 적어 줘.`, "W-7731"],
        ["149초 뒤에 답하는 서버", 149_000, 'browser 도구를 정확히 {"action":"read"} 로 한 번만 부르고 다시 부르지 마. 답에 나온 확인 번호를 그대로 적어 줘. 도구가 오류를 주면 그 글을 그대로 적어 줘.', "S-149000"],
      ] as const) {
        if (only && !name.includes(only)) continue;
        used = []; cutBy.length = 0; turn++; aiId = `${ai}-slow-${ms}`; sleepMs = ms;
        const a = await askAi(ai!, prompt);
        say(`${a.out.includes(good) ? "통과" : "실패"} ${ai} ${a.model} · ${name}: 부름 ${used.length}번(${used.map(u => `${(u.ms / 1000).toFixed(1)}초${u.error ? " 오류" : ""}`).join(", ")}), 모두 ${a.sec.toFixed(1)}초, 먼저 끊음: ${cutBy.join(", ") || "없음"} · 답: ${a.out.slice(-200).replace(/\n/g, " ")}`);
        await team.clear();
      }
    } finally { site.stop(); }
    return;
  }
  say("| AI | 과제 | 됨 | 초 | browser 부름 | 거절·오류 | 도구 시간(초) | 받은 글자 | 다른 도구 | 넣은 토큰 | 낸 토큰 |\n|---|---|---|---|---|---|---|---|---|---|---|");
  for (const task of picked.filter(t => t.ask)) {
    const facts = await task.truth(); used = []; cutBy.length = 0; turn++; aiId = `${ai}-${task.id}-${turn}`;
    const a = await askAi(ai!, task.ask!), after = task.id === "kma" ? await task.truth() : facts, ok = task.good!(a.out, facts) || task.good!(a.out, after);
    if (log) writeFileSync(join(log, `${aiId}.answer.txt`), `${ok ? "됨" : "안 됨"}\n${a.out}\n\n정답 자료: ${facts.length}개\n${facts.slice(0, 200).join("\n").slice(0, 8_000)}`);
    say(`| ${ai} ${a.model} | ${task.id} | ${ok ? "됨" : "안 됨"} | ${a.sec.toFixed(1)} | ${used.length} | ${used.filter(u => u.error).length} | ${(used.reduce((n, u) => n + u.ms, 0) / 1000).toFixed(1)} | ${used.reduce((n, u) => n + u.chars, 0)} | ${Object.entries(Object.groupBy(a.tools.filter(t => !/browser/.test(t)), t => t)).map(([t, l]) => `${t} ${l!.length}`).join(", ") || "-"} | ${a.tokens || "?"} | ${a.made || "?"} |${cutBy.length ? ` 끊김 ${cutBy.join(", ")}` : ""}`);
    await team.clear();
  }
}
/** 부름 하나가 80초 안팎 걸리는 가짜 사이트: 18초 뒤에 오는 화면 둘, 28초에 걸쳐 오는 파일, 내릴 때마다 느리게 더 나오는 목록. */
function slowSite(): { base: string; stop(): void } {
  const page = (body: string) => new Response(`<!doctype html><meta charset=utf-8><title>느린 화면</title>${body}`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  const made = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 120, fetch: async req => {
    const { pathname } = new URL(req.url);
    if (pathname === "/one") { await Bun.sleep(18_000); return page("<p>첫 화면</p>"); }
    if (pathname === "/two") { await Bun.sleep(18_000); return page(`<h1>확인 번호 W-7731</h1><div id=l></div><script>let n=0;const more=()=>{for(let i=0;i<30;i++){const p=document.createElement("p");p.textContent="줄 "+(++n);l.append(p)}};more();let wait=0;addEventListener("scroll",()=>{if(wait||innerHeight+scrollY<document.body.scrollHeight-50)return;wait=1;fetch("/more").then(()=>{more();wait=0})});location.href="/file"</script>`); }
    if (pathname === "/more") { await Bun.sleep(900); return new Response("ok"); }
    if (pathname === "/file") { let i = 0; return new Response(new ReadableStream({ async pull(c) { if (i++ >= 28) return c.close(); c.enqueue(new Uint8Array(100_000).fill(65)); await Bun.sleep(1_000); } }), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="slow.bin"' } }); }
    return new Response("x", { status: 404 });
  } });
  return { base: `http://127.0.0.1:${made.port}`, stop: () => void made.stop(true) };
}
let ended = false;
const end = async (code: number): Promise<never> => {
  if (!ended) { ended = true; await team.stop().catch(() => undefined); await browser.close().catch(() => undefined); const left = await alive().catch(() => -1); if (left) say(`실패 끝난 뒤 남은 프로세스 ${left}개`); void server?.stop(true); if (ai === "gemini") rmSync(join(AGY, "mcp", AGY_SERVER), { recursive: true, force: true }); for (const at of [tmpdir(), "/tmp"]) rmSync(join(at, `iamceo-ab-${new Bun.CryptoHasher("sha256").update(browser.dir).digest("hex").slice(0, 12)}`), { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); }
  process.exit(code);
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void end(130));

say(`부하 ${load()} · 브라우저 ${/Testing (\S+)/.exec(Bun.spawnSync([explicit, "--version"]).stdout.toString())?.[1] ?? "?"}`);
try {
  if (arg("slow-tool") !== undefined) {
    // AI 없이 같은 부름의 시간만 본다.
    const site = slowSite();
    try { for (const args of [{ steps: [{ action: "open", url: `${site.base}/one` }, { action: "open", url: `${site.base}/two` }], all: true }, { action: "read" }] as BrowserToolArgs[]) { const out = await run("slow", args); say(`${(used.at(-1)!.ms / 1000).toFixed(1)}초${out.isError ? " 오류" : ""} ${out.text.slice(0, 300).replace(/\n/g, " / ")}`); } } finally { site.stop(); }
  } else if (look) {
    const out = await run("look", { action: "open", url: look, ...JSON.parse(arg("args") ?? "{}") as object });
    say(out.text); say(`(${used[0]!.ms}ms, ${out.text.length}자)`);
    const more = arg("then"); if (more) for (const one of JSON.parse(more) as BrowserToolArgs[]) { const next = await run("look", one); say(`\n=== ${JSON.stringify(one)}\n${next.text}`); say(`(${used.at(-1)!.ms}ms, ${next.text.length}자)`); }
  }
  else if (!ai) {
    say("| 사이트 | 갈래 | 됨 | 정답 | 부름 | 첫 화면(ms) | 모두(ms) | 글자 | 말 |\n|---|---|---|---|---|---|---|---|---|");
    for (const task of picked) {
      used = []; turn++;
      let out = "", why = "";
      const facts = await task.truth().catch((error: Error) => { why = error.message; return []; });
      const use = async (args: BrowserToolArgs): Promise<string> => { const got = await run("tool", args); if (got.isError) why ||= got.text; return got.text; };
      const whole = async (first: string): Promise<string> => { let text = first, next = /이어서 read from=(\d+)/.exec(first)?.[1]; for (let n = 0; next && n < 30; n++) { const more = await use({ action: "read", from: Number(next) }); text += `\n${more}`; next = /이어서 read from=(\d+)/.exec(more)?.[1]; } return text; };
      try { out = await task.play(use, whole); } catch (error) { why ||= (error as Error).message; }
      const flatOut = bare(flat(out.split("\n").filter(line => !line.startsWith("[웹 화면")).join("\n"))), lost = facts.filter(f => !flatOut.includes(bare(flat(f))));
      say(`| ${task.id} | ${task.kind} | ${why ? "안 됨" : !facts.length ? "눈으로" : lost.length ? "빠짐" : "됨"} | ${facts.length - lost.length}/${facts.length} | ${used.length} | ${used[0]?.ms} | ${used.reduce((n, u) => n + u.ms, 0)} | ${used.reduce((n, u) => n + u.chars, 0)} | ${siteSaid(used)}${why ? ` ${why.slice(0, 200)}` : ""}${lost.length ? ` 빠진 것: ${lost.slice(0, 3).map(f => f.slice(0, 80)).join(" / ")}` : ""} |`);
      if (log) { writeFileSync(join(log, `${task.id}.out.txt`), out); if (lost.length) writeFileSync(join(log, `${task.id}.lost.txt`), lost.join("\n")); }
      await team.clear();
      await Bun.sleep(1_000);
    }
  } else await withAi();
  await end(0);
} catch (error) { say("오류", error); await end(1); }
