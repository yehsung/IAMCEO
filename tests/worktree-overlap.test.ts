// 0.4.0(S5) 겹침: 작업본끼리 같은 파일을 고쳤을 때 총괄에게만, 깨우지 않고, 새로울 때만 알린다.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { V040_READY } from "../server/project-flow.ts";
import { worktreeOverlaps } from "../server/worktree-overlap.ts";
import { spawnGit } from "../server/worktrees.ts";
import { commit, head, mergeWorld, until, write, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(60_000);
const ready = V040_READY as Record<string, boolean>, closers: (() => unknown)[] = [];
beforeEach(() => { ready.mergeCards = true; });
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); ready.mergeCards = false; });

const LINES = "하나\n둘\n셋\n넷\n다섯\n여섯\n일곱\n여덟\n아홉\n";
async function two(opts: Parameters<typeof mergeWorld>[1] = {}) {
  const t = await mergeWorld(closers, { files: { "src/화면.ts": LINES, "bun.lock": "1\n" }, ...opts });
  const pay = await t.add("결제 연동", "pay"), login = await t.add("로그인", "login");
  await t.orch.worktrees.overlapsIdle();
  return { ...t, pay, login };
}
const warnings = (t: MergeWorld) => t.notes(t.lead).filter(n => /겹침|충돌 예상/.test(n.text));
const measure = async (t: MergeWorld) => { t.orch.worktrees.checkOverlaps(t.project.id); await t.orch.worktrees.overlapsIdle(); };

test("턴이 끝나면 잰다. 떨어진 줄이면 겹침, 같은 줄이면 충돌 예상이고 깨우지 않는다. 같은 짝은 새 파일이나 충돌로 바뀔 때만 다시 알린다", async () => {
  const t = await two();
  commit(t.pay.wt.path, { "src/화면.ts": LINES.replace("하나", "결제") }, "결제");
  await measure(t);
  expect(warnings(t)).toEqual([]);
  // 커밋하지 않은 변경도 본다.
  write(t.login.wt.path, { "src/화면.ts": LINES.replace("아홉", "로그인") });
  await t.orch.sendUserMessage(t.project.id, { text: "로그인을 고쳐 주세요", targetMemberId: t.login.member.id });
  await until(() => t.runner.isBusy(t.login.member.id), "일 시작");
  await t.endTurn(t.login.member);
  await until(() => warnings(t).length > 0, "턴 끝의 알림");
  expect(warnings(t)).toHaveLength(1);
  expect(warnings(t)[0]).toMatchObject({ kind: "system", wake: 0 });
  expect(warnings(t)[0]!.text).toContain("겹침");
  for (const word of ["결제 연동", "로그인", "src/화면.ts"]) expect(warnings(t)[0]!.text).toContain(word);
  expect(worktreeOverlaps(t.store).of(t.pay.wt.id)).toEqual([{ with: "로그인", files: ["src/화면.ts"], conflict: false }]);
  await measure(t);
  expect(warnings(t)).toHaveLength(1);

  commit(t.login.wt.path, { "src/화면.ts": LINES.replace("하나", "로그인") }, "로그인");
  await measure(t);
  expect(warnings(t)).toHaveLength(2);
  expect(warnings(t)[1]!.text).toContain("충돌 예상");
  expect(worktreeOverlaps(t.store).of(t.login.wt.id)).toEqual([{ with: "결제 연동", files: ["src/화면.ts"], conflict: true }]);
  await measure(t);
  expect(warnings(t)).toHaveLength(2);
  // 대표에게는 새 글이 없다.
  expect(t.store.listMessages(t.project.id).filter(m => /겹침|충돌 예상/.test(`${m.title}${m.body}`))).toEqual([]);
});

test("잠금 파일만 겹치면 조용하다. 반영한 뒤에는 남은 작업본을 앞서 나간 본판과 견준다", async () => {
  const t = await two();
  commit(t.pay.wt.path, { "bun.lock": "결제\n", "src/화면.ts": LINES.replace("하나", "결제") }, "결제");
  commit(t.login.wt.path, { "bun.lock": "로그인\n" }, "로그인");
  await measure(t);
  expect(warnings(t)).toEqual([]);
  commit(t.login.wt.path, { "src/화면.ts": LINES.replace("하나", "로그인") }, "로그인 화면");
  await t.orch.sendUserMessage(t.project.id, { text: "결제를 반영해 주세요" });
  const merged = await t.call(t.lead, "team_merge", { member: "pay", user_quote: "결제를 반영해 주세요" });
  expect(merged.isError).toBeFalsy();
  await t.orch.worktrees.overlapsIdle();
  expect(warnings(t)).toHaveLength(1);
  expect(warnings(t)[0]!.text).toContain("main");
  expect(worktreeOverlaps(t.store).of(t.login.wt.id)).toEqual([{ with: "main", files: ["src/화면.ts"], conflict: true }]);
});

test("준비되기 전에는 아무것도 재지 않는다. git 을 읽지 못하면 조용히 건너뛰고 앞의 기록을 둔다", async () => {
  let broken = false;
  const t = await two({ spawn: (argv, o) => broken && argv.includes("merge-tree") ? Promise.resolve({ code: 128, stdout: "", stderr: "fatal", timedOut: false }) : spawnGit(argv, o) });
  commit(t.pay.wt.path, { "src/화면.ts": LINES.replace("하나", "결제") }, "결제");
  commit(t.login.wt.path, { "src/화면.ts": LINES.replace("하나", "로그인") }, "로그인");
  ready.mergeCards = false;
  await measure(t);
  expect(warnings(t)).toEqual([]);
  ready.mergeCards = true;
  await measure(t);
  const before = worktreeOverlaps(t.store).of(t.pay.wt.id), base = head(t.work);
  expect(before).toHaveLength(1);
  broken = true;
  commit(t.login.wt.path, { "새.ts": "1\n" }, "하나 더");
  await measure(t);
  expect(worktreeOverlaps(t.store).of(t.pay.wt.id)).toEqual(before);
  // 작업본 폴더가 사라져도 던지지 않는다.
  broken = false;
  rmSync(join(t.login.wt.path), { recursive: true, force: true });
  await measure(t);
  expect(worktreeOverlaps(t.store).of(t.pay.wt.id)).toEqual([]);
  expect(warnings(t)).toHaveLength(1);
  expect(head(t.work)).toBe(base);
});
