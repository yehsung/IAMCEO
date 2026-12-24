/**
 * 시험이 git 을 부를 때의 PATH. macOS 의 /usr/bin/git 은 부를 때마다 Xcode 안의 진짜 git 을 찾아 다시 실행하는 껍데기라, 한 번에 드는 CPU 가 두 배가
 * 넘는다(12-25 측정: 30번에 0.40초 → 0.15초). git 을 수백 번 부르는 시험은 그 껍데기가 찾아 주는 바로 그 git 을 이름 하나짜리 폴더로 바로 부른다.
 * 찾지 못하면 예전 PATH 그대로다. 껍데기를 거치는 길은 tests/git-guard.test.ts·git-truncated.test.ts·worktree-off 스냅샷이 본다.
 */
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SYSTEM = "/usr/bin:/bin";
function realGit(): string {
  try {
    const found = Bun.spawnSync(["/usr/bin/xcrun", "-f", "git"], { stdout: "pipe", stderr: "ignore" }), path = found.stdout.toString().trim();
    return found.exitCode === 0 && path.startsWith("/") ? path : "/usr/bin/git";
  } catch { return "/usr/bin/git"; }
}
/** 껍데기가 찾아 주는 진짜 git. 찾지 못하면 /usr/bin/git. */
export const REAL_GIT = realGit();
function gitPath(): string {
  if (REAL_GIT === "/usr/bin/git") return SYSTEM;
  const dir = mkdtempSync(join(tmpdir(), "iamceo-git-"));
  symlinkSync(REAL_GIT, join(dir, "git"));
  return `${dir}:${SYSTEM}`;
}
export const GIT_PATH = gitPath();
