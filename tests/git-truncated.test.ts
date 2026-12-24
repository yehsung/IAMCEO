// 0.4.0 둘째 묶음: git 출력이 상한(4MB)에서 잘렸는지 알리는 GitResult.truncated.
import { expect, test } from "bun:test";
import { spawnGit } from "../server/worktrees.ts";

const env = { PATH: "/usr/bin:/bin" };
const LIMIT = 4 * 1024 * 1024;
const zeros = (bytes: number, to = "") => spawnGit(["/bin/sh", "-c", `/usr/bin/head -c ${bytes} /dev/zero ${to}`], { timeoutMs: 10_000, env });

test("표준 출력이 상한을 넘어 뒤를 버렸을 때만 truncated 가 있다. 종료 값과 나머지 칸은 그대로다", async () => {
  const cut = await zeros(6 * 1024 * 1024);
  expect(cut).toMatchObject({ code: 0, stderr: "", timedOut: false, truncated: true });
  expect(cut.stdout.length).toBeGreaterThanOrEqual(LIMIT);
  expect(cut.stdout.length).toBeLessThan(6 * 1024 * 1024);
  // 딱 상한만큼이면 버린 것이 없다.
  for (const bytes of [1, 10, LIMIT]) expect(await zeros(bytes)).toEqual({ code: 0, stdout: "\0".repeat(bytes), stderr: "", timedOut: false });
});

test("표준 오류만 넘쳤으면 표준 출력은 온전하므로 칸이 없다. 시간이 넘으면 출력을 버리고 timedOut 만 알린다", async () => {
  const noisy = await zeros(6 * 1024 * 1024, ">&2; printf ok");
  expect(noisy.stdout).toBe("ok");
  expect("truncated" in noisy).toBe(false);
  expect(await spawnGit(["/bin/sh", "-c", "/usr/bin/head -c 6000000 /dev/zero; exec /bin/sleep 20"], { timeoutMs: 700, env })).toEqual({ code: -1, stdout: "", stderr: "", timedOut: true });
});
