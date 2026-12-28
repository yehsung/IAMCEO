// 0.5.0: Codex 설정(config.toml)에 적힌 모델을 지금 계정이 쓸 수 있는가. 띄우기 전(model-refusal.ts)과 점검표(doctor.ts)가 같은 답을 쓴다.
//
// Codex 는 계정이 쓸 수 있는 모델을 <CODEX_HOME>/models_cache.json 에 받아 둔다. 요금제를 내리거나 계정을 바꾸면 설정에 남은 모델이 그 목록에 없고,
// 그대로 띄우면 첫 글이 "The '…' model is not supported …" 로 끝난다(0.180.0 실측). 믿을 수 없는 목록이면 짐작하지 않는다(null).
// 읽기만 한다. auth.json 은 열지 않고 고친 시각만 본다.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { codexOtherSignIn } from "./cli-login.ts";

/** 이보다 오래된 목록은 믿지 않는다(그사이 요금제나 목록이 바뀌었을 수 있다). Codex 는 켤 때마다 새로 받는다. */
const LIST_MAX_AGE_MS = 24 * 3_600_000;

type Table = Record<string, unknown>;
const table = (value: unknown): Table | null => value && typeof value === "object" && !Array.isArray(value) ? value as Table : null;
const word = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const toml = (path: string): Table | null => { try { return table(Bun.TOML.parse(readFileSync(path, "utf8"))); } catch { return null; } };

/**
 * 설정 파일이 정한 모델과 생각 깊이. 프로필을 고른 설정이면 그 묶음의 값이 먼저다. 없거나 못 읽으면 null.
 * cwd 를 주면 그 폴더의 프로젝트 설정(.codex/config.toml)이 사용자 설정을 덮는다(Codex 와 같다. 가까운 폴더가 먼저).
 */
export function codexConfigModel(home: string, cwd: string | null = null): { model: string | null; effort: string | null } {
  let top = toml(join(home, "config.toml"));
  for (const own of cwd ? projectConfigs(cwd, home).reverse() : []) top = { ...top, ...own, profiles: { ...table(top?.profiles), ...table(own.profiles) } };
  const chosen = table(table(top?.profiles)?.[word(top?.profile) ?? ""]);
  return { model: word(chosen?.model) ?? word(top?.model), effort: word(chosen?.model_reasoning_effort) ?? word(top?.model_reasoning_effort) };
}

/**
 * 사용자 설정에 적힌 MCP 서버의 이름. 비서는 IAMCEO 도구만 싣고 뜨므로 이것들을 끈다(`-c mcp_servers.<이름>.enabled=false`, 0.180.0 실측).
 * 설정에 없는 이름을 끄면 Codex 가 'invalid transport' 로 뜨지 않고, 점이나 따옴표가 든 이름은 -c 로 가리킬 수 없다. 그런 것은 넣지 않는다.
 */
export function codexServers(home: string): string[] {
  const servers = table(toml(join(home, "config.toml"))?.mcp_servers);
  return Object.entries(servers ?? {}).filter(([name, one]) => /^[A-Za-z0-9_-]{1,64}$/.test(name) && name !== "iamceo" && (word(table(one)?.command) || word(table(one)?.url))).map(([name]) => name);
}

/**
 * 이 폴더에서 띄우면 읽히는 프로젝트의 .codex/config.toml 들(가까운 폴더부터). git 뿌리부터 그 폴더까지 보고, git 이 아니면 그 폴더만 본다.
 * 위로 끝까지 올라가면 본사처럼 홈 아래에 있는 폴더에서 사용자의 ~/.codex/config.toml 을 프로젝트 설정으로 잘못 본다.
 */
function projectConfigs(cwd: string, home: string): Table[] {
  const dirs: string[] = [];
  let root = false;
  for (let dir = cwd, last = ""; dir !== last && !root; last = dir, dir = dirname(dir)) { dirs.push(dir); root = existsSync(join(dir, ".git")); }
  return (root ? dirs : [cwd]).map(dir => join(dir, ".codex")).filter(dir => real(dir) !== real(home)).map(dir => toml(join(dir, "config.toml"))).filter((own): own is Table => own !== null);
}
const picksModel = (own: Table): boolean => ["model", "model_provider", "profile"].some(key => own[key] !== undefined);
const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };

const release = (version: unknown): string | null => typeof version === "string" ? /\d+\.\d+\.\d+/.exec(version)?.[0] ?? null : null;

export interface CodexListQuery { home: string; /** 설치된 Codex 의 판. 모르면 null(목록을 믿지 않는다). */ version: string | null; cwd?: string | null; env?: Record<string, string | undefined>; now?: number }

/**
 * 지금 계정이 아는 모델 이름 모두(숨긴 것 포함). 이 목록으로 판단해도 될 때만이고, 아니면 null 이다:
 * 목록이 없거나 하루 넘게 오래됐다, 다른 판의 Codex 가 받았다, 목록보다 로그인 기록이 새롭다(계정을 바꿨을 수 있다), API 키나 다른 공급자를 쓴다, 프로젝트 설정이 모델을 정한다.
 */
export function codexAccountModels(query: CodexListQuery): Set<string> | null {
  const { home, cwd = null, env = process.env, now = Date.now() } = query;
  try {
    const cache = table(JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8")));
    const fetched = Date.parse(word(cache?.fetched_at) ?? "");
    if (!Array.isArray(cache?.models) || !Number.isFinite(fetched) || now - fetched > LIST_MAX_AGE_MS || fetched - now > 60_000) return null;
    const version = release(query.version);
    if (!version || release(cache.client_version) !== version) return null;
    const signedIn = statSync(join(home, "auth.json"), { throwIfNoEntry: false });
    if (signedIn && signedIn.mtimeMs > fetched) return null;
    const config = toml(join(home, "config.toml"));
    if (env.CODEX_API_KEY?.trim() || codexOtherSignIn(home, env) || config && ["openai_base_url", "model_catalog_json", "oss_provider"].some(key => config[key] !== undefined)) return null;
    const profile = table(table(config?.profiles)?.[word(config?.profile) ?? ""]);
    if (profile?.model_provider !== undefined && profile.model_provider !== "openai") return null;
    if (cwd && projectConfigs(cwd, home).some(picksModel)) return null;
    const names = cache.models.map(model => word(table(model)?.slug)).filter((slug): slug is string => slug !== null);
    return names.length ? new Set(names) : null;
  } catch { return null; }
}
