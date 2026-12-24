// 디스크-7: 시험이 /private/tmp 에 남긴 폴더를 다음 실행이 치운다. 우리 이름이고 이 사용자의 것이며 세 시간 넘은 것만.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderFixture } from "./folder-fixture.ts";
import { FIXED_PREFIXES, FIXED_STALE_MS, sweepFixedRoots } from "./preload-tmp.ts";

test("세 시간 넘게 그대로인 우리 시험 폴더만 지운다", () => {
  const base = mkdtempSync(join(tmpdir(), "sweep-"));
  const later = Date.now() + FIXED_STALE_MS + 60_000;
  const make = (name: string) => { mkdirSync(join(base, name)); writeFileSync(join(base, name, "f"), "x"); return join(base, name); };
  const old = make("iamceo-folders-aB3dE9");
  const others = [make("iamceo-check.aB3dE9"), make("iamceo-folders"), make("iamceo-folders-aB3dE"), make("iamceo-work-aB3dE9"), make("my-iamceo-ops-aB3dE9"), make("other-aB3dE9")];
  const file = join(base, "iamceo-ops-aB3dE9"); writeFileSync(file, "x");
  const link = join(base, "iamceo-log-aB3dE9"); symlinkSync(others[5]!, link);
  // 수정 시각은 옛 것을 물려받을 수 있어, 되돌릴 수 없는 변경 시각(ctime)도 함께 본다.
  utimesSync(old, 1, 1);
  expect(sweepFixedRoots(base)).toEqual([]);
  expect(sweepFixedRoots(base, later)).toEqual([old]);
  expect(existsSync(old)).toBe(false);
  for (const path of [...others, file, link]) expect(existsSync(path)).toBe(true);
});

test("folderFixture 는 닫을 때 제 폴더를 지운다", async () => {
  const f = await folderFixture();
  expect(existsSync(f.root)).toBe(true);
  await f.close();
  expect(existsSync(f.root)).toBe(false);
});

test("/private/tmp 를 글자로 적어 폴더를 만드는 시험은 치울 이름 목록에 있다", () => {
  // iq·iqu 는 소켓 경로가 짧아야 하는 격리 실행의 자리이고, 만든 쪽이 끝날 때 지운다.
  const known = new Set([...FIXED_PREFIXES, "iq", "iqu"]), missing: string[] = [];
  for (const dir of [import.meta.dir, join(import.meta.dir, "fixtures")]) for (const name of readdirSync(dir)) {
    if (!name.endsWith(".ts")) continue;
    for (const match of readFileSync(join(dir, name), "utf8").matchAll(/mkdtempSync\(\s*["'`]\/(?:private\/)?tmp\/([^"'`]*)/g)) {
      if (!known.has(match[1]!.replace(/-$/, ""))) missing.push(`${name}: ${match[1]}`);
    }
  }
  expect(missing).toEqual([]);
});
