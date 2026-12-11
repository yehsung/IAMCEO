// 0.2.13: 팀장에게 싣지 않을 수 있는 대표의 Claude 플러그인(MCP 서버를 함께 띄우는 것)을 찾는다. 읽기만 한다.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CACHE_MS = 60_000;
let cache: { home: string; at: number; ids: string[] } | null = null;

/** 사용자의 Claude 설정 폴더. CLAUDE_CONFIG_DIR 이 있으면 그것(Claude Code 와 같은 규칙). */
export function claudeConfigDir(env: Record<string, string | undefined> = process.env): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

/**
 * 설치된 플러그인 가운데 MCP 서버를 함께 띄우는 것의 id(예: vercel@claude-plugins-official).
 * 근거: plugins/installed_plugins.json 의 설치 폴더에 .mcp.json 이 있거나 .claude-plugin/plugin.json 에 mcpServers 가 있다.
 * 켜져 있는지는 보지 않는다(꺼 둔 플러그인을 다시 꺼도 해가 없다). 무엇을 못 읽으면 빈 목록이다(그 팀장은 사용자 설정 그대로 뜬다).
 */
export function mcpPluginIds(home = claudeConfigDir(), now = Date.now()): string[] {
  if (cache && cache.home === home && now - cache.at < CACHE_MS) return cache.ids;
  const ids: string[] = [];
  try {
    const installed = JSON.parse(readFileSync(join(home, "plugins", "installed_plugins.json"), "utf8")) as { plugins?: Record<string, { installPath?: unknown }[]> };
    for (const [id, entries] of Object.entries(installed.plugins ?? {})) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(id) || !Array.isArray(entries)) continue;
      if (entries.some((entry) => typeof entry?.installPath === "string" && hasMcpServers(entry.installPath))) ids.push(id);
    }
  } catch { /* 플러그인을 쓰지 않는 설치 */ }
  ids.sort();
  cache = { home, at: now, ids };
  return ids;
}

function hasMcpServers(dir: string): boolean {
  if (existsSync(join(dir, ".mcp.json"))) return true;
  try {
    const manifest = JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")) as { mcpServers?: unknown };
    return manifest.mcpServers !== undefined && manifest.mcpServers !== null;
  } catch { return false; }
}

/** 시험용: 캐시를 비운다. */
export function resetPluginCache(): void { cache = null; }
