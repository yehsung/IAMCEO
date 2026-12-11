// 'GitHub에서 가져오기'(server/github.ts)가 clone 하는 동안만 거는 보호 두 가지와, 그 값이 저장소 설정에 남았는지 읽는 일(0.2.13, run-verify-7).
// gh 경로(`gh repo clone … -- -c …`)에서는 -c 가 git clone 의 옵션 자리에 들어가 새 저장소의 .git/config 에 그대로 남는다(git 문서:
// clone 의 -c 는 '새로 만든 저장소의 설정'이다). git 경로(`git -c … clone`)는 그 명령에만 적용돼 남지 않는다. 그래서 clone 이 끝나면
// 우리가 넣은 값(값까지 같을 때만)을 지워 두 경로의 결과를 같게 하고, 이미 받은 프로젝트는 점검표(server/devtools.ts)가 알린다.
// 여기는 글자 다루기만 한다(실행 파일을 부르지 않는다). 지우기는 git 이 하게 한다(`git config --file … --unset-all <키> <값 정규식>`).
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface CloneHardening { key: string; value: string }

/** clone 하는 동안의 보호: 저장소가 file:// 로 다른 로컬 저장소를 끌어오지 못하게, 템플릿 등으로 들어온 훅이 돌지 않게. */
export const CLONE_HARDENING: readonly CloneHardening[] = [
  { key: "protocol.file.allow", value: "never" },
  { key: "core.hooksPath", value: "/dev/null" },
];

/** git 명령줄에 넣는 -c 인자(예전과 같은 순서). */
export function cloneHardeningFlags(): string[] {
  return CLONE_HARDENING.flatMap(item => ["-c", `${item.key}=${item.value}`]);
}

function unquote(raw: string): string {
  let out = "", quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "\\" && i + 1 < raw.length) { const next = raw[++i]!; out += next === "n" ? "\n" : next === "t" ? "\t" : next; continue; }
    if (ch === '"') { quoted = !quoted; continue; }
    if (!quoted && (ch === "#" || ch === ";")) break;
    out += ch;
  }
  return out.trim();
}

/**
 * git 설정 글에서 (키, 값) 줄을 읽는다. 키는 'section.subsection.name' 꼴이고 section·name 은 소문자로 맞춘다.
 * `[protocol "file"]` 과 옛 꼴 `[protocol.file]` 을 같은 키로 읽는다. include 는 따라가지 않는다(가져오기가 만든 저장소에는 없다).
 */
export function gitConfigEntries(text: string): { key: string; value: string }[] {
  const entries: { key: string; value: string }[] = [];
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    const header = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(trimmed);
    if (header) {
      const [name, ...rest] = header[1]!.split(".");
      const sub = header[2] !== undefined ? header[2].replace(/\\(.)/g, "$1") : rest.join(".").toLowerCase();
      section = sub ? `${name!.toLowerCase()}.${sub}` : name!.toLowerCase();
      continue;
    }
    const pair = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(trimmed);
    if (!pair || !section) continue;
    entries.push({ key: `${section}.${pair[1]!.toLowerCase()}`, value: pair[2] === undefined ? "true" : unquote(pair[2]) });
  }
  return entries;
}

/** 이 설정 글에 우리 보호값이 값까지 그대로 남아 있는 것들. */
export function hardeningLeft(text: string): CloneHardening[] {
  const entries = gitConfigEntries(text);
  return CLONE_HARDENING.filter(item => entries.some(entry => entry.key === item.key.toLowerCase() && entry.value === item.value));
}

/** 우리 값과 같은 줄만 지우는 `git config` 인자. 값 정규식을 처음부터 끝까지 고정해 다른 값(예: core.hooksPath=.husky)은 건드리지 않는다. */
export function hardeningUnsetArgs(configPath: string, item: CloneHardening): string[] {
  return ["config", "--file", configPath, "--unset-all", item.key, `^${item.value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`];
}

/**
 * 프로젝트 폴더의 .git/config 경로와 그 글. .git 이 진짜 폴더이고 config 가 보통 파일일 때만(링크·worktree 의 .git 파일은 보지 않는다).
 * 없으면 null.
 */
export function readRepoConfig(folder: string): { path: string; text: string } | null {
  try {
    const dir = join(folder, ".git"), path = join(dir, "config");
    if (!lstatSync(dir).isDirectory()) return null;
    const file = lstatSync(path);
    if (!file.isFile() || file.size > 1024 * 1024) return null;
    return { path, text: readFileSync(path, "utf8") };
  } catch { return null; }
}

/** 훅을 따로 설치하는 도구의 표식. 되돌린 뒤 '훅을 다시 설치해야 할 수 있다'고만 알린다(설치 명령은 돌리지 않는다). */
export const HOOK_INSTALLERS = [".husky", ".pre-commit-config.yaml", ".pre-commit-config.yml", "lefthook.yml", "lefthook.yaml", ".lefthook.yml", ".lefthook.yaml"] as const;

export function hookInstallers(folder: string): string[] {
  return HOOK_INSTALLERS.filter(name => { try { lstatSync(join(folder, name)); return true; } catch { return false; } });
}
