// Antigravity CLI 가 한도 뒤에 입력칸 아래로 띄우는 한도 메뉴(1.6.6, 12-30 실측). 떠 있는 동안에는 입력칸을 읽을 수 없어 글을 넣지도 세션을 끝내지도 못한다.
// - 이 메뉴는 정확히 알아볼 때만 Esc 한 번으로 닫는다. Enter 는 고른 줄(처음에는 결제 페이지)을 연다: Enter·방향키·글자는 어떤 때도 보내지 않는다.
// - 키를 보내고 닫힌 것을 확인하는 일은 core.ts closeLimitMenu 하나가 한다.
// - 모르는 창이 입력칸을 가렸으면 키를 보내지 않는다. 화면을 가려서 저장해 두고(다음 고침의 근거) 터미널에서 닫아 달라고 말한다.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageMenu } from "./api-outage.ts";
import { GEMINI_PROMPT, GEMINI_RULE, GEMINI_STATUS_DEFAULT, GEMINI_STATUS_MAX_LINES, GEMINI_STATUS_OURS, geminiDraft } from "./runner/gemini-screen.ts";
import { redactAll } from "./secret-mask.ts";

const KEEP = 5;
export const geminiLimitScreenDir = (home: string): string => join(home, "diagnostics", "gemini-limit-screens");

const MENU_BANNER = /^Antigravity CLI\s+quota limit reached$/i, MENU_TITLE = /^Quota limit reached(?:\s+\([^()]+\))?$/, MENU_KEYS = /^Keyboard: ↑\/↓ Navigate\s+enter Select\s+esc Close$/;
const MENU_NOT_NOW = /^(?:> | {2})Not now$/, MENU_MAX_LINES = 40;
/**
 * 한도 메뉴. 입력칸(가로줄 사이의 `>`)이 비어 있고, 그 바로 아래에 `Quota limit reached` 머리글과 고른 줄 하나, `Not now`, `esc Close` 안내가 함께 있을 때만 돌려준다.
 * 하나라도 다르면(쓰던 글, 다른 메뉴, 대화에 인용된 글) null 이다. 풀리는 때는 `/usage` 로 안다(usage-switch.ts).
 */
export function geminiLimitMenu(screen: string): UsageMenu | null {
  if (screen.includes("\x1b")) return null;
  const lines = screen.split(/\r?\n/).map(line => line.trimEnd());
  let end = lines.length, status = 0;
  const skipBlank = () => { while (end > 0 && !lines[end - 1]) end--; };
  skipBlank();
  while (end > 0 && (GEMINI_STATUS_OURS.test(lines[end - 1]!) || GEMINI_STATUS_DEFAULT.test(lines[end - 1]!))) { status++; end--; }
  if (status < 1 || status > GEMINI_STATUS_MAX_LINES) return null;
  skipBlank();
  if (!MENU_KEYS.test(lines[end - 1] ?? "")) return null;
  let rule = end - 2;
  while (rule >= 0 && end - rule <= MENU_MAX_LINES && !GEMINI_RULE.test(lines[rule]!)) rule--;
  if (rule < 0 || !GEMINI_RULE.test(lines[rule]!)) return null;
  const rows = lines.slice(rule + 1, end - 1).filter(Boolean), title = rows.findIndex(row => MENU_TITLE.test(row));
  if (title < 0 || rows.slice(0, title).some(row => !MENU_BANNER.test(row))) return null;
  const options = rows.slice(title + 1);
  if (options.filter(row => GEMINI_PROMPT.test(row)).length !== 1 || !options.some(row => MENU_NOT_NOW.test(row))) return null;
  // 메뉴를 걷어 낸 화면이 늘 보던 빈 입력칸이어야 한다.
  if (geminiDraft([...lines.slice(0, rule + 1), "IAMCEO"].join("\n")) !== "") return null;
  const raw = [...rows, lines[end - 1]!].join("\n");
  return { fingerprint: createHash("sha256").update(raw).digest("hex"), raw, resetsAt: null };
}

/** 입력칸이 가려진 화면인가. 빈 화면은 아직 모르는 것이다. */
export const geminiScreenCovered = (screen: string): boolean => screen.trim() !== "" && geminiDraft(screen) === null;
/** 메일 주소, 열쇠 모양, 집 폴더 이름, 오류 번호를 가린다. */
export const maskLimitScreen = (screen: string): string => redactAll(screen.split(homedir()).join("~")).replace(/[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g, "***").replace(/(Error ID:\s*)\S+/g, "$1***");

export function saveGeminiLimitScreen(home: string, screen: string, now = Date.now()): string {
  const dir = geminiLimitScreenDir(home), path = join(dir, `${new Date(now).toISOString().replaceAll(":", "-")}.txt`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, maskLimitScreen(screen), { mode: 0o600 });
  chmodSync(path, 0o600);
  for (const old of readdirSync(dir).filter(name => name.endsWith(".txt")).sort().slice(0, -KEEP)) rmSync(join(dir, old), { force: true });
  return path;
}
