// 서버의 쉴 때 CPU: 전용 브라우저가 없는 서버, 있지만 쓰지 않은 서버, 한 번 쓰고 쉬는 서버를 60초씩 견준다(scripts/browser-budget.ts --part=server).
// 진짜 서버를 통째로 띄운다(startOpsRuntime). 환경을 물려받지 않는 자식 프로세스라 임시 홈·빈 포트를 쓰고, AI 실행기는 없다. 다른 IAMCEO 서버·키체인·알림에 닿지 않는다.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ownBrowsers } from "../server/site-browser/sweep.ts";
import { systemProcesses } from "../server/process-tree.ts";

type Mode = "none" | "idle" | "used";
const NAMES: Record<Mode, string> = { none: "브라우저 없음", idle: "있지만 안 씀", used: "쓰고 쉼" };
interface Result { cpu: number; opened: string; read: string; tools: string[]; left: number; daemon: boolean; rested: number }

export async function serverIdle(browser: string, agent: string, say: (text: string) => void, check: (what: string, ok: boolean, detail?: unknown) => void, seconds = 60): Promise<void> {
  const site = (await import("./browser-site.ts")).browserSite(), got = {} as Record<Mode, Result>;
  try {
    for (const mode of ["none", "idle", "used"] as const) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-idle-")));
      try {
        for (const dir of ["home", "iamceo", "claude", "codex", "gemini", "tmp", "work"]) mkdirSync(join(root, dir), { mode: 0o700 });
        const nowhere = "/usr/bin/false", env = {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "ko_KR.UTF-8", HOME: join(root, "home"), TMPDIR: join(root, "tmp"), IAMCEO_TEST: "1", IAMCEO_PORT: "0", IAMCEO_HOME: join(root, "iamceo"),
          IAMCEO_CORE_SOCKET: join(root, "no-core.sock"), IAMCEO_HERDR_SOCKET: join(root, "no-herdr.sock"), IAMCEO_CORE_BIN: nowhere, IAMCEO_CLAUDE_BIN: nowhere, IAMCEO_CODEX_BIN: nowhere, IAMCEO_GEMINI_BIN: nowhere, HERDR_BIN_PATH: nowhere,
          CLAUDE_CONFIG_DIR: join(root, "claude"), CODEX_HOME: join(root, "codex"), IAMCEO_GEMINI_HOME: join(root, "gemini"), IAMCEO_BROWSER_PATH: browser, IAMCEO_AGENT_BROWSER_PATH: agent };
        const one = Bun.spawn([process.execPath, import.meta.path, "--child", root, mode, site.base, String(seconds)], { cwd: resolve(import.meta.dir, ".."), env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
        const [out, err, code] = await Promise.all([new Response(one.stdout).text(), new Response(one.stderr).text(), one.exited]), line = out.split("\n").find(l => l.startsWith("RESULT "));
        if (code !== 0 || !line) throw new Error(`서버(${mode})가 ${code} 로 끝남: ${err.slice(-1_500)} ${out.slice(-500)}`);
        got[mode] = JSON.parse(line.slice(7)) as Result;
      } finally {
        // 데몬의 소켓은 경로가 길어 /tmp 에 둔다(server/site-browser/agent.ts).
        rmSync(join("/tmp", `iamceo-ab-${new Bun.CryptoHasher("sha256").update(join(root, "iamceo/browser")).digest("hex").slice(0, 12)}`), { recursive: true, force: true }); rmSync(root, { recursive: true, force: true });
      }
    }
  } finally { site.stop(); }
  const share = (mode: Mode) => got[mode].cpu / seconds * 100;
  say(`\n| 서버 | 쉬는 ${seconds}초 동안 CPU |\n|---|---|`);
  for (const mode of ["none", "idle", "used"] as const) say(`| ${NAMES[mode]} | ${got[mode].cpu.toFixed(2)}초(${share(mode).toFixed(2)}%) |`);
  check("서버의 쉴 때 CPU: 브라우저가 있어도 차이 0.5% 안쪽", share("idle") - share("none") <= 0.5 && share("used") - share("none") <= 0.5);
  check("진짜 서버 통째로: PM 이 browser 도구를 받고, 열고, 다시 읽는다", got.used.tools.includes("browser") && got.used.opened.includes("[웹 화면") && got.used.opened.includes("아무 일 없음") && got.used.read.includes("앞서 준 화면과 같다"), got.used);
  check(`진짜 서버 통째로: 쉬면 브라우저와 데몬이 끝난다(${got.used.rested}초)`, got.used.left === 0 && !got.used.daemon && got.idle.left === 0, got.used);
  check("진짜 서버 통째로: 브라우저가 없는 서버는 browser 도구를 보이지 않는다", !got.none.tools.includes("browser"), got.none.tools);
}

async function child(root: string, mode: Mode, base: string, seconds: number): Promise<void> {
  if (process.env.IAMCEO_TEST !== "1" || process.env.HOME !== join(root, "home") || process.env.IAMCEO_HOME !== join(root, "iamceo")) throw new Error("격리한 환경에서만 돈다");
  const { loadConfig, updateConfigFile } = await import("../server/config.ts");
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], keepAwake: false });
  const config = loadConfig(), { startOpsRuntime } = await import("../bin/iamceo.ts"), { Orchestrator, ownBrowserParts } = await import("../server/orchestrator.ts"), { listAgentTools, handleAgentTool } = await import("../server/agent-tools.ts");
  type Orch = InstanceType<typeof Orchestrator>; type Store = Orch["store"];
  let orch!: Orch, store!: Store;
  const runtime = await startOpsRuntime(config, {
    createOrchestrator: (settings, at) => { store = at; return orch = new Orchestrator({ config: settings, store: at, runners: new Map(), secretaryAlways: true,
      // 운영의 조립 그대로. 가짜 사이트(127.0.0.1)만 열어 준다.
      siteLogin: mode === "none" ? null : { ...ownBrowserParts(settings, at, { allowLocal: true, allow: async () => true, peer: () => true, install: { created: () => {} } }), allowLocal: true } }); },
    client: { send: async () => ({ state: "unavailable" as const, reason: "idle" }), status: () => [], close() {} }, maintenanceDelayMs: 2_000_000_000, secretaryAlways: true,
  });
  const result: Result = { cpu: 0, opened: "", read: "", tools: [], left: 0, daemon: false, rested: 0 };
  try {
    const cwd = join(root, "work"), project = store.createProject({ name: "재기", cwd }); orch.adoption.created(project.id);
    const pm = store.createMember({ projectId: project.id, kind: "conductor", handle: "pm", name: "PM", cwd, backend: "core" });
    result.tools = listAgentTools(pm, orch).map(tool => tool.name);
    const profile = join(config.home, "browser/profile"), app = orch.siteBrowser?.install.current()?.root, left = async () => app ? (await ownBrowsers(systemProcesses, [app], profile)).length : 0;
    if (mode === "used") {
      const use = async (args: Record<string, unknown>) => { return (await handleAgentTool(orch, pm, "browser", args)).text; };
      if (!app) throw new Error("브라우저 실행 파일을 찾지 못함"); result.opened = (await use({ action: "open", url: `${base}/like` })).slice(0, 1_500); result.read = (await use({ action: "read" })).slice(0, 500);
      // 운영에서는 턴이 끝나고 데몬 3분, 탭과 브라우저 10분이다. 여기서는 짧게 줄여 끝나는 것만 본다.
      const team = Reflect.get(orch.browserTeam!, "limits") as Record<string, number>, own = Reflect.get(orch.siteBrowser!, "limits") as Record<string, number>, at = Date.now();
      Object.assign(team, { daemonMs: 1_000, tabMs: 1_000 }); Object.assign(own, { restMs: 1_000 });
      while ((await left()) && Date.now() - at < 90_000) await Bun.sleep(500);
      result.rested = Math.round((Date.now() - at) / 1_000);
      result.daemon = [...(Reflect.get(orch.browserTeam!, "seats") as Map<string, { daemon: { closed: boolean } | null }>).values()].some(seat => seat.daemon && !seat.daemon.closed);
    }
    result.left = await left();
    await Bun.sleep(5_000); Bun.gc(true); await Bun.sleep(1_000);
    const from = process.cpuUsage(); await Bun.sleep(seconds * 1_000); const spent = process.cpuUsage(from);
    result.cpu = (spent.user + spent.system) / 1e6;
  } finally { await runtime.stop(); }
  console.log(`RESULT ${JSON.stringify(result)}`);
}
if (import.meta.main) { const [flag, root, mode, base, seconds] = process.argv.slice(2); if (flag !== "--child") { console.error("scripts/browser-budget.ts --part=server 로 돌린다"); process.exit(2); } try { await child(root!, mode as Mode, base!, Number(seconds)); process.exit(0); } catch (error) { console.error(error); process.exit(1); } }
