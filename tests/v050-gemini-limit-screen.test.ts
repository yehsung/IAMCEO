// 0.5.0: Antigravity 가 한도 뒤에 창을 띄우면 키를 보내지 않고, 화면을 가려서 저장하고, 카드에 할 일을 적는다. 창 화면은 지어낸 것이다(진짜는 아직 본 적이 없다).
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { geminiLimitScreenDir, geminiScreenCovered, saveGeminiLimitScreen } from "../server/gemini-limit-screen.ts";
import { carryWorld } from "./carry-world.ts";
import { until } from "./secretary-fixture.ts";

setDefaultTimeout(60_000);
const COVERED = ["  Antigravity CLI", `  someone@example.com   ${homedir()}/work`, "", "Quota limit reached", "> Upgrade your plan", "  Add AI credits", "  Switch model", "  Not now", "", "esc to close"].join("\n");
const real = (name: string) => readFileSync(join(import.meta.dir, "fixtures/cli/gemini/1.5.14", `${name}.txt`), "utf8");
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("입력칸이 보이는 화면과 빈 화면은 창이 아니다", () => {
  expect(geminiScreenCovered(real("idle-default"))).toBe(false);
  expect(geminiScreenCovered("")).toBe(false);
  expect(geminiScreenCovered(COVERED)).toBe(true);
});

test("저장한 화면에는 메일과 집 폴더 이름이 없고, 나만 읽을 수 있고, 다섯 개까지만 남는다", () => {
  const home = mkdtempSync(join(tmpdir(), "iamceo-limit-screen-")); dirs.push(home);
  const path = saveGeminiLimitScreen(home, COVERED), text = readFileSync(path, "utf8");
  expect(text).toContain("Quota limit reached"); expect(text).not.toContain("someone@"); expect(text).not.toContain(homedir());
  expect(statSync(path).mode & 0o777).toBe(0o600);
  for (let i = 1; i < 8; i++) saveGeminiLimitScreen(home, COVERED, Date.now() + i * 1000);
  expect(readdirSync(geminiLimitScreenDir(home))).toHaveLength(5);
});

test("한도 뒤에 창이 떠 있으면 카드에 '터미널에서 Esc'를 적고 화면을 한 번 저장한다. 키는 보내지 않는다", async () => {
  const w = await carryWorld("gemini");
  (w.orch as unknown as { usageSwitch: { limitScreenWaits: number[] } }).usageSwitch.limitScreenWaits = [1, 20];
  w.runner.screen = async () => COVERED;
  await w.hears("전단지 봐 줘"); await w.limited();
  await until(() => !!w.store.listDecisions(w.project.id).find(d => d.usageLimit)?.detail.includes("터미널에서 Esc를 눌러 주세요"), "카드 안내");
  expect(readdirSync(geminiLimitScreenDir(w.home))).toHaveLength(1);
});

test("입력칸이 보이면 아무것도 저장하지 않는다", async () => {
  const w = await carryWorld("gemini");
  (w.orch as unknown as { usageSwitch: { limitScreenWaits: number[] } }).usageSwitch.limitScreenWaits = [1, 1];
  w.runner.screen = async () => real("idle-default");
  await w.hears("전단지 봐 줘"); await w.limited(); await Bun.sleep(60);
  expect(() => readdirSync(geminiLimitScreenDir(w.home))).toThrow();
  expect(w.store.listDecisions(w.project.id).find(d => d.usageLimit)!.detail).not.toContain("Esc");
});
