// 0.3.1(3차 실측 N6 서버 쪽): 비서 판 요약에 싣는 '저장소' 한 줄. 서버가 파일로 아는 것만 적는다 — 저장소 원격(remote)이 있는지·어느 주소(호스트만)인지,
// 이름난 배포 설정 파일이 있는지. 12-21 실측에서 원격도 배포처도 없는 저장소인데 비서가 배포·푸시 확인 단추에 '운영 서버'·'메인 브랜치'를 지어냈다.
// - git 명령은 부르지 않는다(git-branch.ts 와 같은 까닭: 명령줄 도구가 없는 Mac 의 설치 창, 판 요약은 동기 함수). .git 과 config 파일만 읽는다.
// - 봉투마다 부르므로 폴더마다 REPO_FACTS_CACHE_MS 동안 다시 읽지 않는다.
// - 원격 주소의 계정·토큰(https://user:token@host/…)은 싣지 않는다. 호스트 이름만 싣는다.
// - AI 에게 주는 글이라 shared/server-text.ts 에 넣지 않는다(secretary-conversation.ts 와 같은 원칙).
import { readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readSmallFile } from "./git-branch.ts";

/** 같은 폴더를 다시 읽지 않는 시간. 팀장이 원격을 더하면 이만큼 안에 판 요약에 보인다. */
export const REPO_FACTS_CACHE_MS = 30_000;
const CACHE_MAX = 256;
/** 폴더를 거슬러 올라가며 .git 을 찾는 깊이 한도(git-branch.ts 와 같다). */
const MAX_DEPTH = 64;
/** 판 요약에 싣는 원격 수 한도. */
const REMOTES_SHOWN = 3;
/** config 를 읽는 바이트 한도. */
const CONFIG_LIMIT = 256 * 1024;

/** 이름난 배포 설정(저장소 맨 위·프로젝트 폴더에 있으면 그 이름). */
const DEPLOY_MARKERS: readonly (readonly [string, string])[] = [
  ["vercel.json", "Vercel"], [".vercel", "Vercel"], ["netlify.toml", "Netlify"], ["fly.toml", "Fly.io"], ["firebase.json", "Firebase"],
  ["wrangler.toml", "Cloudflare"], ["wrangler.json", "Cloudflare"], ["wrangler.jsonc", "Cloudflare"], ["render.yaml", "Render"], ["CNAME", "GitHub Pages"],
];
/** .github/workflows 안 파일 이름이 이 꼴이면 배포 작업이 있는 것으로 본다. */
const DEPLOY_WORKFLOW = /deploy|pages|publish|release/i;

const cache = new Map<string, { at: number; line: string | null }>();

/** 저장소에서 서버가 읽은 것. */
export interface RepoFacts {
  /** git 작업본인가(.git 을 찾았는가). */
  repo: boolean;
  /** 원격 이름과 호스트('github.com'). 주소가 이 컴퓨터의 폴더면 host 'local', 알 수 없는 꼴이면 null. */
  remotes: { name: string; host: string | null }[];
  /** 찾은 배포 설정 이름(겹치지 않게, 찾은 차례). */
  deploy: string[];
}

/**
 * 판 요약의 '저장소' 한 줄(예: '저장소: 원격 없음(이 컴퓨터에만 있음) · 배포처: 모름(배포 설정 없음)'). 폴더가 없거나 비었으면 null(싣지 않는다).
 * 같은 폴더는 REPO_FACTS_CACHE_MS 동안 다시 읽지 않는다.
 */
export function repoFactsLine(cwd: string | null | undefined, now = Date.now()): string | null {
  if (!cwd?.trim()) return null;
  const key = resolve(cwd);
  const hit = cache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < REPO_FACTS_CACHE_MS) return hit.line;
  let line: string | null;
  try {
    const facts = readRepoFacts(key);
    line = facts ? formatRepoFacts(facts) : null;
  } catch { line = null; }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { at: now, line });
  return line;
}

/** 시험용: 캐시를 비운다. */
export function clearRepoFactsCache(): void { cache.clear(); }

/** 한 줄로(AI 가 읽는 글). */
export function formatRepoFacts(facts: RepoFacts): string {
  const place = (host: string | null) => host === "local" ? "이 컴퓨터의 다른 폴더" : host ?? "주소 모름";
  const shown = facts.remotes.slice(0, REMOTES_SHOWN).map(r => `${r.name}(${place(r.host)})`).join(", ");
  const more = facts.remotes.length > REMOTES_SHOWN ? ` 외 ${facts.remotes.length - REMOTES_SHOWN}개` : "";
  const repo = !facts.repo ? "git 저장소 아님" : facts.remotes.length ? `원격 ${shown}${more}` : "원격 없음(이 컴퓨터에만 있음)";
  const deploy = facts.deploy.length ? `배포 설정 있음: ${facts.deploy.join(", ")}` : "배포처: 모름(배포 설정 없음)";
  return `저장소: ${repo} · ${deploy}`;
}

/** 폴더에서 저장소 사실을 읽는다. 폴더가 없으면 null. */
export function readRepoFacts(cwd: string): RepoFacts | null {
  const stat = statSync(cwd, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return null;
  const found = findRepo(cwd);
  const remotes = found ? remotesOf(readSmallFile(configPath(found.gitDir), CONFIG_LIMIT) ?? "") : [];
  const roots = [...new Set([found?.root, cwd].filter((dir): dir is string => !!dir))];
  return { repo: !!found, remotes, deploy: deployMarkers(roots) };
}

/** 작업본 맨 위 폴더와 git 폴더(git-branch.ts gitDirOf 와 같은 규칙: 남의 저장소는 읽지 않는다, `.git` 파일이면 gitdir 줄). */
function findRepo(start: string): { root: string; gitDir: string } | null {
  let dir = start;
  const uid = process.getuid?.() ?? -1;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const dotGit = join(dir, ".git");
    const stat = statSync(dotGit, { throwIfNoEntry: false });
    if (stat && stat.uid !== uid && stat.uid !== 0) return null;
    if (stat?.isDirectory()) return { root: dir, gitDir: dotGit };
    if (stat?.isFile()) {
      const text = readSmallFile(dotGit, 4096);
      const pointer = text === null ? undefined : /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(text)?.[1];
      return pointer ? { root: dir, gitDir: resolve(dir, pointer) } : null;
    }
    if (stat) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** 원격 설정이 든 config. 작업본(linked worktree)의 git 폴더에는 `commondir`(공용 git 폴더, 보통 상대 경로)가 있다. */
function configPath(gitDir: string): string {
  const common = readSmallFile(join(gitDir, "commondir"), 4096)?.trim();
  return join(common ? (isAbsolute(common) ? common : resolve(gitDir, common)) : gitDir, "config");
}

/** git config 글에서 `[remote "이름"]` 과 그 url(첫 것). 이름 차례대로. */
export function remotesOf(config: string): RepoFacts["remotes"] {
  const urls = new Map<string, string | null>();
  let current: string | null = null;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (section) {
      current = section[1]!.toLowerCase() === "remote" && section[2] !== undefined ? section[2] : null;
      if (current !== null && !urls.has(current)) urls.set(current, null);
      continue;
    }
    if (current === null || urls.get(current)) continue;
    const value = /^url\s*=\s*(.*)$/i.exec(line)?.[1];
    if (value !== undefined) urls.set(current, value.replace(/\s+[#;].*$/, "").replace(/^"(.*)"$/, "$1").trim() || null);
  }
  return [...urls].map(([name, url]) => ({ name, host: url ? hostOf(url) : null }));
}

/** 원격 주소의 호스트(계정·토큰·경로는 버린다). 이 컴퓨터의 폴더면 'local', 알 수 없으면 null. */
export function hostOf(url: string): string | null {
  if (/^file:/i.test(url) || url.startsWith("/") || url.startsWith(".") || url.startsWith("~")) return "local";
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^/:?#]+)/i.exec(url);
  const scp = scheme ? null : /^(?:[^@/:]+@)?([^/:]+):/.exec(url);
  const host = (scheme?.[1] ?? scp?.[1] ?? "").toLowerCase();
  return /^[a-z0-9][a-z0-9.-]{0,252}$/.test(host) ? host : null;
}

/** 폴더들에서 찾은 배포 설정 이름. */
function deployMarkers(dirs: readonly string[]): string[] {
  const out = new Set<string>();
  for (const dir of dirs) {
    for (const [file, name] of DEPLOY_MARKERS) if (statSync(join(dir, file), { throwIfNoEntry: false })) out.add(name);
    try {
      if (readdirSync(join(dir, ".github", "workflows")).some(file => /\.ya?ml$/i.test(file) && DEPLOY_WORKFLOW.test(file))) out.add("GitHub Actions 배포 작업");
    } catch { /* 없다 */ }
  }
  return [...out];
}
