// 0.2.13: 팀장에게 싣는 개인 도구·자동 압축 크기·문맥 기준 옮기기(12-11 토큰 사용 실측 뒤).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { providerLaunch } from "../server/runner/providers.ts";
import type { RunnerMember, StartOpts } from "../server/runner/types.ts";
import { mcpPluginIds, resetPluginCache } from "../server/claude-plugins.ts";
import { loadConfig } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { Bus } from "../server/bus.ts";
import { Store } from "../server/store.ts";
import { codexServers } from "../server/codex-model.ts";
import { Orchestrator } from "../server/orchestrator.ts";

const dirs: string[] = [];
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
const tmp = (prefix: string) => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir; };

const member = (extra: Partial<RunnerMember> = {}): RunnerMember => ({ id: "member-one", sessionGeneration: 1, projectId: "project-one", cli: "claude", handle: "worker", name: "Worker", cwd: "/tmp", sessionId: null, paneId: null, model: null, effort: null, subagentModel: null, permissionMode: "default", kind: "worker", ...extra });

function opts(): StartOpts & { dir: string } {
  const dir = tmp("iamceo-tools-");
  const o = { dir, systemPromptFile: join(dir, "rules.md"), mcpConfigFile: join(dir, "mcp.json"), resume: false };
  writeFileSync(o.systemPromptFile, "rules");
  writeFileSync(o.mcpConfigFile, JSON.stringify({ mcpServers: { iamceo: { command: "/bin/echo", args: [] } } }));
  return o;
}

describe("Claude 를 띄울 때", () => {
  test("커넥터를 끄면 이 프로세스만 claude.ai 커넥터를 싣지 않고, MCP 플러그인은 --settings 에서 끄고, 자동 압축 크기를 넘긴다", () => {
    const o = opts(), settingsFile = join(o.dir, "settings.json");
    writeFileSync(settingsFile, JSON.stringify({ enabledPlugins: { "keep@m": true, "vercel@claude-plugins-official": true } }));
    const launched = providerLaunch(member({ claudeTools: { connectors: false, disablePlugins: ["vercel@claude-plugins-official", "bad name; rm"] }, compactWindow: 500_000 }),
      { ...o, settingsFile }, { claudeBin: "/fake/claude", contextHome: o.dir });
    const settings = JSON.parse(launched.argv[launched.argv.indexOf("--settings") + 1]!);
    expect(settings.enabledPlugins).toEqual({ "keep@m": true, "vercel@claude-plugins-official": false });
    expect(settings.statusLine.command).toContain("iamceo-context-statusline");
    expect(launched.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
    expect(launched.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("500000");
    // 0.2.13 검토: 대표 명령(send·inbox answer)을 막는 표지.
    expect(launched.env.IAMCEO_MEMBER_ID).toBe("member-one");
    expect(launched.argv.join(" ")).not.toContain("bad name");
  });
  test("켜 두면 사용자 설정 그대로이고, 값이 없으면 아무것도 더하지 않는다", () => {
    const o = opts();
    const on = providerLaunch(member({ claudeTools: { connectors: true, disablePlugins: [] } }), o, { claudeBin: "/fake/claude", contextHome: o.dir });
    expect(on.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBeUndefined();
    expect(JSON.parse(on.argv[on.argv.indexOf("--settings") + 1]!).enabledPlugins).toBeUndefined();
    const plain = providerLaunch(member({ compactWindow: 50_000 }), o, { claudeBin: "/fake/claude" });
    expect(plain.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
    expect(plain.argv).not.toContain("--settings");
    // 상태줄 래퍼 없이 띄우는 길에서도 플러그인은 끈다.
    const bare = providerLaunch(member({ claudeTools: { connectors: false, disablePlugins: ["vercel@x"] } }), o, { claudeBin: "/fake/claude" });
    expect(JSON.parse(bare.argv[bare.argv.indexOf("--settings") + 1]!)).toEqual({ enabledPlugins: { "vercel@x": false } });
  });
  test("Codex·Gemini 에는 넣지 않는다", () => {
    const o = opts();
    const codex = providerLaunch(member({ cli: "codex", claudeTools: { connectors: false, disablePlugins: ["vercel@x"] }, compactWindow: 500_000 }), o, { codexBin: "/fake/codex" });
    expect(codex.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBeUndefined();
    expect(codex.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
    expect(codex.env.IAMCEO_MEMBER_ID).toBe("member-one");
  });
});

describe("MCP 서버를 띄우는 플러그인 찾기", () => {
  test("설치 폴더에 .mcp.json 이 있거나 plugin.json 에 mcpServers 가 있는 것만, 이름 순으로", () => {
    resetPluginCache();
    const home = tmp("iamceo-claude-home-");
    const dir = (name: string) => { const d = join(home, "plugins", "cache", name); mkdirSync(join(d, ".claude-plugin"), { recursive: true }); return d; };
    const vercel = dir("vercel"), skills = dir("skills"), figma = dir("figma");
    writeFileSync(join(vercel, ".mcp.json"), "{}");
    writeFileSync(join(skills, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "skills" }));
    writeFileSync(join(figma, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "figma", mcpServers: { figma: {} } }));
    writeFileSync(join(home, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: {
      "vercel@official": [{ installPath: vercel }], "skills@official": [{ installPath: skills }], "figma@official": [{ installPath: figma }],
      "../evil": [{ installPath: vercel }], "gone@x": [{ installPath: join(home, "missing") }],
    } }));
    expect(mcpPluginIds(home)).toEqual(["figma@official", "vercel@official"]);
    resetPluginCache();
    expect(mcpPluginIds(join(home, "none"))).toEqual([]);
  });
});

describe("문맥 기준 옮기기와 프로젝트별 개인 도구", () => {
  const open = (dir: string) => { const config = loadConfig({ IAMCEO_HOME: dir, IAMCEO_PORT: "0" }); const db = openDb(config.dbPath); return { db, store: new Store(db, new Bus()), path: config.dbPath }; };
  test("옛 기본 70 은 한 번만 40 으로 옮기고, 대표가 고른 다른 값은 둔다", () => {
    const a = tmp("iamceo-basis-");
    let s = open(a);
    expect(s.store.getSettings().compactAtPct).toBe(40);
    s.db.close();
    // 0.2.12 DB 흉내: 70 이 저장돼 있고 표식이 없다.
    const raw = new Database(s.path);
    raw.run("INSERT INTO settings (key, value) VALUES ('compactAtPct', '70') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    raw.run("DELETE FROM settings WHERE key = 'compactBasis'");
    raw.close();
    s = open(a);
    expect(s.store.getSettings().compactAtPct).toBe(40);
    s.store.patchSettings({ compactAtPct: 70 });
    s.db.close();
    s = open(a);
    expect(s.store.getSettings().compactAtPct).toBe(70); // 표식 뒤에 대표가 다시 고른 70 은 그대로
    s.db.close();
    const b = tmp("iamceo-basis-custom-");
    s = open(b); s.db.close();
    const raw2 = new Database(s.path);
    raw2.run("INSERT INTO settings (key, value) VALUES ('compactAtPct', '55') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    raw2.run("DELETE FROM settings WHERE key = 'compactBasis'");
    raw2.close();
    s = open(b);
    expect(s.store.getSettings().compactAtPct).toBe(55);
    s.db.close();
  });
  test("개인 도구는 기본 끔, 프로젝트마다 따로 저장되고 프로젝트에 실린다", () => {
    const s = open(tmp("iamceo-member-tools-"));
    const p1 = s.store.createProject({ name: "하나", cwd: tmpdir() }), p2 = s.store.createProject({ name: "둘", cwd: tmpdir() });
    expect(s.store.memberTools(p1.id)).toEqual({ connectors: false, plugins: false });
    expect(s.store.setMemberTools(p1.id, { plugins: true })).toEqual({ connectors: false, plugins: true });
    expect(s.store.setMemberTools(p1.id, { connectors: true })).toEqual({ connectors: true, plugins: true });
    expect(s.store.memberTools(p2.id)).toEqual({ connectors: false, plugins: false });
    expect(s.store.requireProject(p1.id).memberTools).toEqual({ connectors: true, plugins: true });
    expect(() => s.store.setMemberTools("nope", { plugins: true })).toThrow();
    s.db.close();
  });
  test("프로젝트에서 켜도 비서에는 싣지 않고, PM·팀장에는 싣는다", () => {
    // 비서는 도구 설명을 미루지 않고 다 실어, 커넥터를 켠 프로젝트에서 첫 턴에 46만 토큰을 읽었다(12-26 실측).
    resetPluginCache();
    const launch = (Orchestrator.prototype as unknown as { claudeLaunch(m: unknown): { claudeTools: unknown } }).claudeLaunch;
    const self = { store: { memberTools: () => ({ connectors: true, plugins: true }) }, providerHomes: { claudeHome: tmp("iamceo-no-plugins-") }, compactWindow: () => 500_000 };
    const tools = (kind: string) => launch.call(self, { cli: "claude", kind, projectId: "p" }).claudeTools;
    expect(tools("secretary")).toEqual({ connectors: false, disablePlugins: [] });
    expect(tools("conductor")).toEqual({ connectors: true, disablePlugins: [] });
    expect(tools("lead")).toEqual({ connectors: true, disablePlugins: [] });
    resetPluginCache();
  });
  test("0.5.0: 비서는 사용자 설정과 프로젝트에 적힌 MCP 서버도 싣지 않는다. 다른 팀원은 그대로다", () => {
    const o = opts(), argv = (m: Partial<RunnerMember>) => providerLaunch(member(m), o, { claudeBin: "/fake/claude", codexBin: "/fake/codex" }).argv;
    expect(argv({ kind: "secretary" })).toContain("--strict-mcp-config"); expect(argv({ kind: "worker" })).not.toContain("--strict-mcp-config");
    const home = tmp("iamceo-codex-home-");
    writeFileSync(join(home, "config.toml"), '[mcp_servers.notes-one]\ncommand = "/bin/echo"\n[mcp_servers.far]\nurl = "https://example.com/mcp"\n[mcp_servers."with.dot"]\ncommand = "/bin/echo"\n[mcp_servers.iamceo]\ncommand = "/bin/echo"\n[mcp_servers.broken]\nenabled = true\n');
    expect(codexServers(home)).toEqual(["notes-one", "far"]); expect(codexServers(tmp("iamceo-codex-none-"))).toEqual([]);
    const codex = argv({ cli: "codex", kind: "secretary", codexOffServers: codexServers(home) });
    expect(codex).toContain("mcp_servers.notes-one.enabled=false"); expect(codex).toContain("mcp_servers.far.enabled=false"); expect(codex.some(a => a.startsWith("mcp_servers.iamceo.command="))).toBe(true);
    expect(argv({ cli: "codex", kind: "worker" }).some(a => a.endsWith("enabled=false"))).toBe(false);
  });
});
