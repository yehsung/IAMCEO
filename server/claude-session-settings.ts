// 0.3.5: IAMCEO 가 띄우는 Claude 세션에만 넘기는 설정 세 가지. 이미 넘기는 --settings 값에 합친다(orchestrator.ts writeRunFiles).
// 대표의 설정 파일은 읽기만 하고 바꾸지 않는다. 대표가 손수 띄운 세션에는 아무 영향이 없다.
// 이름과 값은 Claude Code 2.1.357 실행 파일의 설명과 실제 실행으로 확인했다(12-23): 28KB 출력이 파일 경로와 앞 2천 자로 줄고(메인·서브에이전트 모두) 파일에는 전체가 남았고,
// 스킬 목록에서 아래 이름들이 설명 없이 실렸고, 거절한 세션의 기록에는 글이 들어가지 않고 보낸 세션은 "Your message to another session was refused" 안내를 받았다.
// 지어낸 이름의 설정을 함께 넘겨도 경고나 오류 없이 돌았다(이 이름을 모르는 옛 CLI 에서도 해가 없다).
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { claudeConfigDir } from "./claude-plugins.ts";

/**
 * 명령 하나의 출력이 대화에 바로 들어오는 글자 수(CLI 기본 3만, 4천~12만 8천). 넘으면 전체는 파일로 남고 Claude 는 앞부분 약 2천 자와 그 경로를 받는다.
 * 1만 6천: 12-21~23 의 명령 출력 가운데 이 크기를 넘는 것은 메인 3.9%·에이전트 7.0%뿐이다. 더 낮추면(1만 2천: 8.3%·14.6%) 잘린 출력을 다시 읽는 호출이 는다.
 */
export const BASH_OUTPUT_MAX_CHARS = 16_000;

/**
 * 이름만 싣는 스킬(설명 없이. 부르면 그대로 돈다). 11-23~12-23 세션 기록에서 거의 불리지 않았고 이름만으로 쓰임을 알 수 있는 것만 넣는다.
 * 대표·프로젝트가 만든 스킬과 플러그인 스킬은 넣지 않는다(플러그인 스킬에는 이 설정이 듣지 않는다). 이름이 같은 자기 스킬이 있으면 claudeSessionSettings 가 뺀다.
 * ship·steward 도 넣지 않는다: 'AI 가 스스로 부르지 말라'는 말이 설명에 들어 있어, 설명을 빼면 그 말도 빠진다.
 */
export const NAME_ONLY_SKILLS: readonly string[] = [
  "claude-approvals", "code-review", "eval-builder", "fewer-permission-prompts", "init", "keybindings-help", "loop", "plugin-authoring", "run", "schedule",
  "security-review", "simplify", "update-config",
  ...["android-widget-builder", "built-in-browser", "chrome-browser", "computer-use", "deep-research", "docs", "docx", "google-workspace", "import-memory",
    "iphone-widget-builder", "morning", "pdf", "pptx", "skill-creator", "xlsx"].map((name) => `anthropic-skills:${name}`),
];

export interface ClaudeSessionSettings {
  bashOutputMaxChars?: number;
  skillOverrides?: Record<string, "name-only">;
  crossSessionInbound?: "refuse";
}

/** 설정 파일 하나. 없거나 읽지 못하면 빈 값. */
function settingsAt(path: string): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

/** 이 세션이 스킬을 읽는 `.claude` 폴더들: 대표의 것, 작업 폴더의 것, 작업 폴더가 저장소의 안쪽 폴더면 저장소 맨 위까지의 것. */
function skillRoots(claudeHome: string, projectDirs: readonly string[]): string[] {
  const roots = new Set([claudeHome]), home = homedir();
  for (const start of projectDirs) {
    const chain: string[] = [];
    let repository = false;
    for (let dir = resolve(start), up = ""; dir !== up && (dir !== home || !chain.length); up = dir, dir = dirname(dir)) {
      chain.push(join(dir, ".claude"));
      if (existsSync(join(dir, ".git"))) { repository = true; break; }
    }
    for (const root of repository ? chain : chain.slice(0, 1)) roots.add(root);
  }
  return [...roots];
}
/** 대표나 프로젝트가 같은 이름으로 만든 스킬(옛 모양인 명령 파일 포함)이 있는가. 그러면 이름만 싣는 대상이 기본 스킬이 아니라 그 스킬이 된다. */
function ownSkill(roots: readonly string[], name: string): boolean {
  return roots.some((root) => existsSync(join(root, "skills", name, "SKILL.md")) || existsSync(join(root, "commands", `${name}.md`)));
}

/**
 * --settings 는 사용자·프로젝트 설정보다 앞선다. 그래서 대표나 프로젝트가 직접 정한 값(꺼 둔 스킬, 정한 출력 크기)은 여기서 빼고 넘긴다:
 * 'off' 로 꺼 둔 스킬을 '이름만'으로 다시 켜지 않는다. projectDirs 는 그 세션의 작업 폴더와 프로젝트 폴더(작업본 세션은 둘이 다르다)다.
 * refusePeers 는 비서 모드의 PM 만 참이다: 다른 Claude 세션이 직접 보낸 글(SendMessage)을 거절해 보고가 IAMCEO 를 거치게 한다. 보낸 쪽은 거절됐다는 답을 받는다.
 * 'hold' 는 쓰지 않는다(누가 그 터미널에서 풀어 줄 때까지 글이 갇힌다).
 */
export function claudeSessionSettings(input: { claudeHome?: string; projectDirs: readonly string[]; refusePeers: boolean }): ClaudeSessionSettings {
  const claudeHome = input.claudeHome ?? claudeConfigDir(), roots = skillRoots(claudeHome, input.projectDirs);
  const files = [join(claudeHome, "settings.json"),
    ...[...new Set(input.projectDirs)].flatMap((dir) => [join(dir, ".claude", "settings.json"), join(dir, ".claude", "settings.local.json")])];
  const chosen = files.map(settingsAt);
  const skillsSet = new Set(chosen.flatMap((s) => s.skillOverrides && typeof s.skillOverrides === "object" ? Object.keys(s.skillOverrides) : []));
  // CLI 의 설명으로는 이 설정이 환경 변수 BASH_MAX_OUTPUT_LENGTH 보다 앞선다. 설정 파일의 env 로 정해 둔 것도 그대로 둔다.
  const sized = chosen.some((s) => s.bashOutputMaxChars !== undefined || (s.env as Record<string, unknown> | undefined)?.BASH_MAX_OUTPUT_LENGTH !== undefined);
  return {
    ...(sized ? {} : { bashOutputMaxChars: BASH_OUTPUT_MAX_CHARS }),
    skillOverrides: Object.fromEntries(NAME_ONLY_SKILLS.filter((name) => !skillsSet.has(name) && !ownSkill(roots, name)).map((name) => [name, "name-only" as const])),
    ...(input.refusePeers ? { crossSessionInbound: "refuse" as const } : {}),
  };
}
