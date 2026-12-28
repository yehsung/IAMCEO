// 0.5.0: Antigravity CLI 가 한도 뒤에 띄우는 창. 진짜 화면을 아직 본 적이 없어 키를 보내지 않는다.
// 입력칸이 보이지 않으면 화면을 가려서 저장해 두고(다음 고침의 근거), 부르는 쪽이 터미널에서 Esc 를 누르라고 카드에 적는다.
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { composerDraft } from "./runner/core.ts";
import { redactAll } from "./secret-mask.ts";

const KEEP = 5;
export const geminiLimitScreenDir = (home: string): string => join(home, "diagnostics", "gemini-limit-screens");

/** 입력칸이 가려진 화면인가. 빈 화면은 아직 모르는 것이다. */
export const geminiScreenCovered = (screen: string): boolean => screen.trim() !== "" && composerDraft("gemini", screen) === null;
/** 메일 주소, 열쇠 모양, 집 폴더 이름을 가린다. */
export const maskLimitScreen = (screen: string): string => redactAll(screen.split(homedir()).join("~")).replace(/[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g, "***");

export function saveGeminiLimitScreen(home: string, screen: string, now = Date.now()): string {
  const dir = geminiLimitScreenDir(home), path = join(dir, `${new Date(now).toISOString().replaceAll(":", "-")}.txt`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, maskLimitScreen(screen), { mode: 0o600 });
  chmodSync(path, 0o600);
  for (const old of readdirSync(dir).filter(name => name.endsWith(".txt")).sort().slice(0, -KEEP)) rmSync(join(dir, old), { force: true });
  return path;
}
