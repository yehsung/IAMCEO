// 0.4.0(S6) 되돌리기: 턴 앞뒤의 저장, 누가 바꿨는지 가리기, 되돌리기와 취소. 진짜 git 과 임시 저장소로 본다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import type { CheckpointItem, Member, RestorePlan, RestoreResult } from "../shared/types.ts";
import { createBackup } from "../server/backup.ts";
import { turnLabel } from "../server/checkpoints.ts";
import { openDb } from "../server/db.ts";
import { projectFlows } from "../server/project-flow.ts";
import { restoreBackup } from "../server/restore.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";
import { api, commit, git, head, mergeWorld, ok, until, write, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(120_000);
let closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.reverse()) await close(); closers = []; });

/** 저장소의 index·HEAD·브랜치·stash 와 우리 것이 아닌 ref. 되돌리기 앞뒤가 같아야 한다. */
const gitState = (dir: string) => {
  const index = ok(dir, "rev-parse", "--path-format=absolute", "--git-path", "index");
  return { head: git(dir, "symbolic-ref", "HEAD").out + head(dir), index: Bun.hash(readFileSync(index)).toString(), stash: git(dir, "stash", "list").out,
    refs: ok(dir, "for-each-ref", "--format=%(refname) %(objectname)").split("\n").filter(line => !/^refs\/iamceo\/(?:ckpt|restore)\//.test(line)) };
};
/** .git 을 뺀 폴더의 모든 파일(이름·실행 권한·내용). */
function files(dir: string, at = "", out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(join(dir, at)).sort()) {
    const rel = at ? `${at}/${name}` : name, stat = lstatSync(join(dir, rel));
    if (rel === ".git" || rel === ".worktrees") continue;
    if (stat.isDirectory()) files(dir, rel, out);
    else out[rel] = `${stat.mode & 0o777} ${stat.isSymbolicLink() ? "link" : Bun.hash(readFileSync(join(dir, rel))).toString(36)}`;
  }
  return out;
}

async function world(opts: Parameters<typeof mergeWorld>[1] = {}) {
  const t = await mergeWorld(closers, opts), call = await api(closers, t);
  // 턴 앞 저장의 상한은 그것을 보는 시험만 쓴다. 다른 시험은 기계가 바빠도 저장을 끝까지 기다린다.
  (t.orch.checkpoints as unknown as { host: { preWaitMs?: number } }).host.preWaitMs = 60_000;
  if (opts.worktrees === false) await projectFlows(t.store).set(t.project.id, { checkpoints: true });
  const get = async <T>(path: string): Promise<T> => { const r = await call("GET", path); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.json() as Promise<T>; };
  const list = (m: Member) => get<CheckpointItem[]>(`/api/members/${m.id}/checkpoints`);
  const plan = (id: string) => get<RestorePlan>(`/api/checkpoints/${id}/plan`);
  /** 그 팀장의 업무 턴 하나: 지시를 받고 work 를 한 뒤 끝난다. */
  const turn = async (m: Member, text: string, work: () => unknown) => {
    await begin(m, text);
    await work();
    await finish(m);
  };
  const begin = async (m: Member, text: string) => {
    const sent = t.runner.sent.length;
    t.store.enqueue({ projectId: m.projectId, memberId: m.id, kind: "instruction", text: `[총괄] ${m.name}에게\n할 일: ${text}`, wake: true });
    void t.orch.pump(m.id);
    await until(() => t.runner.sent.slice(sent).some(s => s.memberId === m.id && s.text.includes(text)), "지시 전달");
  };
  /** 보고를 남기고 끝낸다(보고가 없으면 서버가 보고만 받는 턴을 하나 더 연다). */
  const finish = async (m: Member) => { await t.call(m, "post", { kind: "완료", title: "마침", body: "마침" }); await t.endTurn(m); await t.orch.checkpoints.idle(); };
  const add = async (name: string, handle: string) => { const a = await t.add(name, handle); if (t.runner.isBusy(a.member.id)) await finish(a.member); return a; };
  const restore = (id: string, key: string, requestId = `restore-${crypto.randomUUID()}`) => call("POST", `/api/checkpoints/${id}/restore`, { id: requestId, key });
  const undo = (id: string, requestId = `undo-${crypto.randomUUID()}`) => call("POST", `/api/restores/${id}/undo`, { id: requestId });
  /** 맨 위(가장 최근) 지시 전으로 되돌린다. */
  const back = async (m: Member, label?: string) => {
    const item = (await list(m)).find(i => !label || i.label === label)!, sheet = await plan(item.id), r = await restore(item.id, sheet.key);
    if (r.status !== 200) throw new Error(`${r.status} ${await r.text()}`);
    return { sheet, result: await r.json() as RestoreResult };
  };
  const refs = (dir = t.work) => ok(dir, "for-each-ref", "--format=%(refname)", "refs/iamceo/ckpt", "refs/iamceo/restore").split("\n").filter(Boolean);
  return { ...t, http: call, list, plan, turn, begin, finish, add, restore, undo, back, refs };
}
const code = async (r: Response) => ({ status: r.status, code: (await r.json() as { code?: string }).code });
const paths = (plan: RestorePlan) => plan.restore.map(f => f.path);
const kept = (plan: RestorePlan) => Object.fromEntries(plan.keep.map(k => [k.path, k.why]));

test("한 지시 전으로 되돌리고 취소한다: 고친 것·지운 것·새로 만든 것·실행 권한, 저장소의 index·HEAD·브랜치·stash 는 그대로", async () => {
  const t = await world({ files: { "a.txt": "가\n", "gone.txt": "지울 것\n", "run.sh": "#!/bin/sh\n", "그대로.txt": "x" } });
  const { member, wt } = await t.add("결제 연동", "pay"), dir = wt.path;
  write(dir, { "메모 1.txt": "커밋 안 한 새 파일\n", "a.txt": "가\n커밋 안 한 줄\n" });
  write(dir, { "stash 할 것.txt": "s" }); ok(dir, "add", "stash 할 것.txt"); ok(dir, "stash", "push", "-q", "--", "stash 할 것.txt");
  ok(dir, "add", "a.txt");
  const before = files(dir), state = gitState(dir);
  await t.turn(member, "결제 화면을 고친다", () => {
    write(dir, { "a.txt": "나\n", "새 폴더/새 파일.txt": "새것\n", "메모 1.txt": "덮어씀\n" });
    rmSync(join(dir, "gone.txt"));
    chmodSync(join(dir, "run.sh"), 0o755);
  });
  const after = files(dir);
  expect(gitState(dir)).toEqual(state);
  const items = await t.list(member);
  expect(items).toMatchObject([{ label: "결제 화면을 고친다", files: 5, canRestore: true }]);
  const { sheet, result } = await t.back(member);
  expect(paths(sheet)).toEqual(["a.txt", "gone.txt", "run.sh", "메모 1.txt", "새 폴더/새 파일.txt"]);
  expect(sheet.restore.map(f => f.status)).toEqual(["modified", "deleted", "modified", "modified", "added"]);
  expect(sheet).toMatchObject({ keep: [], merged: false, committed: false, busy: [] });
  expect(result).toMatchObject({ restored: 5, canUndo: true });
  expect(files(dir)).toEqual(before);
  expect(gitState(dir)).toEqual(state);
  const note = t.notes(member).at(-1)!;
  expect(note).toMatchObject({ kind: "system", wake: 0 });
  expect(note.text).toContain("파일 5개를 '결제 화면을 고친다' 앞의 상태로 되돌렸다");

  const undone = await t.undo(result.id);
  expect(await undone.json()).toMatchObject({ restored: 5, canUndo: false });
  expect(files(dir)).toEqual(after);
  expect(gitState(dir)).toEqual(state);
  // 취소한 것은 다시 취소하지 못한다. 다시 되돌릴 수는 있다.
  expect(await code(await t.undo(result.id))).toEqual({ status: 409, code: "restore_unavailable" });
  await t.back(member);
  expect(files(dir)).toEqual(before);
});

test("같은 요청을 두 번 보내도 한 번만 한다. 시트를 본 뒤 파일이 바뀌면 하지 않는다", async () => {
  const t = await world({ files: { "a.txt": "1\n", "b.txt": "1\n" } });
  const { member, wt } = await t.add("화면", "ui");
  await t.turn(member, "고친다", () => write(wt.path, { "a.txt": "2\n", "b.txt": "2\n" }));
  const [item] = await t.list(member), sheet = await t.plan(item!.id);
  write(wt.path, { "b.txt": "손으로 고침\n" });
  expect(await code(await t.restore(item!.id, sheet.key))).toEqual({ status: 409, code: "restore_changed" });
  expect(readFileSync(join(wt.path, "a.txt"), "utf8")).toBe("2\n");
  // 뒤에 손으로 고친 파일은 두고 나머지만 되돌린다.
  const again = await t.plan(item!.id);
  expect(paths(again)).toEqual(["a.txt"]);
  expect(kept(again)).toEqual({ "b.txt": "changed_later" });
  const answers = await Promise.all([t.restore(item!.id, again.key, "same-request-1"), t.restore(item!.id, again.key, "same-request-1")]);
  expect(await Promise.all(answers.map(r => r.json()))).toEqual([{ id: "same-request-1", restored: 1, canUndo: true }, { id: "same-request-1", restored: 1, canUndo: true }]);
  write(wt.path, { "a.txt": "되돌린 뒤 고침\n" });
  expect(await (await t.restore(item!.id, again.key, "same-request-1")).json()).toMatchObject({ restored: 1 });
  expect(await code(await t.undo("same-request-1"))).toEqual({ status: 409, code: "restore_changed" });
  expect(readFileSync(join(wt.path, "a.txt"), "utf8")).toBe("되돌린 뒤 고침\n");
  expect(readFileSync(join(wt.path, "b.txt"), "utf8")).toBe("손으로 고침\n");
  expect(await code(await t.restore(item!.id, "x", "../../etc"))).toMatchObject({ status: 400 });
});

test("이어진 지시 여러 개: 앞 지시 전으로 한 번에 가고, 하나씩 거꾸로도 간다", async () => {
  const t = await world({ files: { "a.txt": "0\n" } });
  const { member, wt } = await t.add("연동", "api"), seen: Record<string, string>[] = [files(wt.path)];
  for (const n of [1, 2, 3]) {
    await t.turn(member, `지시 ${n}`, () => { write(wt.path, { "a.txt": `${n}\n`, [`n${n}.txt`]: `${n}` }); if (n === 2) ok(wt.path, "commit", "-aqm", "둘"); });
    seen.push(files(wt.path));
  }
  expect((await t.list(member)).map(i => i.label)).toEqual(["지시 3", "지시 2", "지시 1"]);
  const first = await t.back(member, "지시 1");
  expect(files(wt.path)).toEqual(seen[0]!);
  expect(first.sheet.committed).toBe(true);
  // 그사이 커밋이 있었으므로 깨워 커밋하게 한다.
  expect(t.notes(member).at(-1)).toMatchObject({ wake: 1 });
  expect(t.notes(member).at(-1)!.text).toContain("되돌린 것을 커밋한 뒤");
  const woken = async (times: number) => { await until(() => t.runner.sent.filter(x => x.text.includes("되돌린 것을 커밋한 뒤")).length === times, "커밋하라는 글"); await t.finish(member); };
  await woken(1);
  expect((await t.undo(first.result.id)).status).toBe(200);
  expect(files(wt.path)).toEqual(seen[3]!);
  await t.back(member, "지시 3");
  expect(files(wt.path)).toEqual(seen[2]!);
  await t.back(member, "지시 2");
  expect(files(wt.path)).toEqual(seen[1]!);
});

test("같은 폴더에서 겹쳐 일한 팀장의 파일, 턴 밖에서 바뀐 파일은 그대로 둔다", async () => {
  const t = await world({ worktrees: false, files: { "mine.txt": "0", "both.txt": "0", "theirs.txt": "0", "hand.txt": "0" } });
  const add = async (name: string, handle: string) => { const { member } = await t.orch.addMember(t.project.id, { name, handle }); await t.orch.pump(member.id); return t.store.requireMember(member.id); };
  const a = await add("하나", "one"), b = await add("둘", "two");
  await t.begin(a, "하나의 일");
  write(t.work, { "mine.txt": "a" });
  await t.begin(b, "둘의 일");
  write(t.work, { "both.txt": "a", "theirs.txt": "b" });
  await t.finish(b);
  // 둘이 함께 일하는 동안에는 되돌리지 않는다.
  const [item] = await t.list(b);
  expect((await t.plan(item!.id)).busy).toEqual(["하나"]);
  const refused = await t.restore(item!.id, (await t.plan(item!.id)).key);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "restore_busy", error: expect.stringContaining("하나") });
  await t.finish(a);
  write(t.work, { "hand.txt": "대표가 고침" });
  await t.turn(a, "하나의 둘째 일", () => write(t.work, { "hand.txt": "a", "late.txt": "a" }));
  const first = (await t.list(a)).at(-1)!, sheet = await t.plan(first.id);
  expect(first.label).toBe("하나의 일");
  expect(paths(sheet)).toEqual(["late.txt", "mine.txt"]);
  expect(kept(sheet)).toEqual({ "both.txt": "together", "theirs.txt": "together", "hand.txt": "changed_later" });
  expect((await t.restore(first.id, sheet.key)).status).toBe(200);
  expect({ mine: readFileSync(join(t.work, "mine.txt"), "utf8"), both: readFileSync(join(t.work, "both.txt"), "utf8"), theirs: readFileSync(join(t.work, "theirs.txt"), "utf8"), hand: readFileSync(join(t.work, "hand.txt"), "utf8") })
    .toEqual({ mine: "0", both: "a", theirs: "b", hand: "a" });
});

describe("뒤 작업을 남기고 끝난 지시", () => {
  type World = Awaited<ReturnType<typeof world>>;
  const read = (t: World, name: string) => existsSync(join(t.work, name)) ? readFileSync(join(t.work, name), "utf8") : null;
  const lead = async (t: World, name: string, handle: string) => { const { member } = await t.orch.addMember(t.project.id, { name, handle }); await t.orch.pump(member.id); return t.store.requireMember(member.id); };
  /** 뒤 작업을 남기고 턴을 끝낸다(실행기의 사유 claude_background_task). */
  const leave = async (t: World, m: Member, kind = "알림") => {
    await t.call(m, "post", { kind, title: "뒤에서 이어 합니다", body: "뒤에서 이어 합니다" });
    t.runner.busy.delete(m.id);
    t.runner.cb({ type: "turn_end", memberId: m.id, finalText: "", isError: false, reason: "claude_background_task" });
    await until(() => !t.runner.isBusy(m.id), "턴 끝");
    await Bun.sleep(20);
    await t.orch.checkpoints.idle();
  };
  /** 뒤 작업이 끝나 Claude 가 스스로 연 턴까지 마치고 쉰다. 서버가 넣은 턴이 아니다. */
  const settle = async (t: World, m: Member) => {
    await t.call(m, "post", { kind: "완료", title: "마침", body: "마침" });
    t.runner.cb({ type: "turn_end", memberId: m.id, finalText: "", isError: false });
    await Bun.sleep(100);
    await t.orch.checkpoints.idle();
    // 서버가 보고만 받는 턴을 더 열었으면 그것도 마친다(파일을 바꾸지 않아 남는 것이 없다).
    if (t.runner.isBusy(m.id)) await t.finish(m);
  };
  const host = (t: World) => (t.orch.checkpoints as unknown as { host: { background: () => boolean; now?: () => number } }).host;

  test("그 작업과 스스로 연 턴이 고친 파일도 그 지시와 함께 되돌린다", async () => {
    const t = await world({ worktrees: false, files: { "first.txt": "0", "later.txt": "0" } }), a = await lead(t, "하나", "one");
    await t.begin(a, "화면 고치기");
    write(t.work, { "first.txt": "a" });
    await leave(t, a);
    // 뒤 작업이 도는 동안에도 지난 지시는 목록에 있다.
    expect((await t.list(a)).map(i => [i.label, i.files])).toEqual([["화면 고치기", 1]]);
    write(t.work, { "later.txt": "a", "new.txt": "a" });
    await settle(t, a);
    const items = await t.list(a);
    expect(items.map(i => [i.label, i.files, i.canRestore])).toEqual([["화면 고치기", 3, true]]);
    const sheet = await t.plan(items[0]!.id);
    expect({ restore: paths(sheet), keep: kept(sheet) }).toEqual({ restore: ["first.txt", "later.txt", "new.txt"], keep: {} });
    expect((await t.restore(items[0]!.id, sheet.key)).status).toBe(200);
    expect([read(t, "first.txt"), read(t, "later.txt"), read(t, "new.txt")]).toEqual(["0", "0", null]);
  });

  test("첫 턴이 파일을 바꾸지 않았어도 뒤에서 한 일을 되돌린다. 끝까지 바꾸지 않았으면 목록에 없다", async () => {
    const t = await world({ worktrees: false, files: { "later.txt": "0" } }), a = await lead(t, "하나", "one");
    await t.begin(a, "조사만");
    await leave(t, a);
    await settle(t, a);
    expect(await t.list(a)).toEqual([]);
    await t.begin(a, "뒤에서 고치기");
    await leave(t, a);
    expect(await t.list(a)).toEqual([]);
    write(t.work, { "later.txt": "a" });
    await settle(t, a);
    expect((await t.list(a)).map(i => [i.label, i.canRestore])).toEqual([["뒤에서 고치기", true]]);
  });

  test("뒤 작업이 도는 채로 다음 지시가 오면 그때까지가 앞 지시의 일이다", async () => {
    const t = await world({ worktrees: false, files: { "gap.txt": "0", "next.txt": "0" } }), a = await lead(t, "하나", "one");
    await t.begin(a, "첫 일");
    await leave(t, a);
    write(t.work, { "gap.txt": "a" });
    host(t).background = () => true;
    await t.turn(a, "둘째 일", () => write(t.work, { "next.txt": "a" }));
    const items = await t.list(a);
    expect(items.map(i => [i.label, i.files])).toEqual([["둘째 일", 1], ["첫 일", 1]]);
    expect(paths(await t.plan(items[0]!.id))).toEqual(["next.txt"]);
    expect(paths(await t.plan(items[1]!.id))).toEqual(["gap.txt", "next.txt"]);
  });

  for (const how of ["뒤 작업이 끝나면", "다음 지시가 오면"]) test(`작업본을 반영한 뒤 ${how} 그 지시로 고친 자기 파일을 여전히 되돌릴 수 있다`, async () => {
    const t = await world({ pmMayMerge: true, files: { "a.txt": "0", "late.txt": "0", "b.txt": "0" } }), { member: a, wt } = await t.add("하나", "one"), two = await t.add("둘", "two");
    await t.turn(two.member, "둘의 일", () => { commit(two.wt.path, { "b.txt": "2" }, "둘"); });
    await t.begin(a, "하나의 일");
    const mine = commit(wt.path, { "a.txt": "1" }, "하나");
    await leave(t, a, "완료");
    // 턴이 끝난 뒤 뒤 작업이 만든 커밋도 함께 반영된다.
    const late = commit(wt.path, { "late.txt": "1" }, "뒤에서");
    await t.call(t.lead, "team_merge", { member: "two" });
    await t.call(t.lead, "team_merge", { member: "one" });
    await until(() => head(wt.path) === head(t.work) && head(wt.path) !== late, "반영하고 맞추기");
    if (how === "뒤 작업이 끝나면") await settle(t, a);
    else { host(t).background = () => true; await t.turn(a, "다음 일", () => write(wt.path, { "next.txt": "1" })); }
    const item = (await t.list(a)).find(i => i.label === "하나의 일")!, sheet = await t.plan(item.id);
    // 함께 들어온 다른 팀장의 일은 그대로 둔다.
    expect({ can: item.canRestore, keep: kept(sheet) }).toEqual({ can: true, keep: { "b.txt": "together" } });
    expect(paths(sheet)).toEqual(["a.txt", "late.txt", ...(how === "다음 지시가 오면" ? ["next.txt"] : [])]);
    // 앞의 HEAD 는 작업본의 기록(reflog)이 사라져도 남는다.
    expect(JSON.parse(t.db.query<{ note: string }, [string]>("SELECT skipped_json AS note FROM turn_checkpoints WHERE id = ?").get(item.id)!.note).heads).toEqual([mine]);
    expect((await t.restore(item.id, sheet.key)).status).toBe(200);
    expect(["a.txt", "late.txt", "b.txt"].map(name => readFileSync(join(wt.path, name), "utf8"))).toEqual(["0", "0", "2"]);
  });

  test("다음 지시를 넣으려다 그만두면 앞 지시가 계속 뒤 작업을 기다린다", async () => {
    const t = await world({ worktrees: false, files: { "gap.txt": "0", "later.txt": "0" } }), a = await lead(t, "하나", "one");
    await t.begin(a, "첫 일");
    await leave(t, a);
    write(t.work, { "gap.txt": "a" });
    host(t).background = () => true;
    const send = t.runner.send.bind(t.runner);
    t.runner.send = async () => ({ ok: false, reason: "not_ready", retryable: false, deliveryEffect: "not_written" }) as never;
    t.store.enqueue({ projectId: t.project.id, memberId: a.id, kind: "instruction", text: "[총괄]\n할 일: 못 넣음", wake: true });
    await t.orch.pump(a.id); await t.orch.checkpoints.idle();
    t.runner.send = send;
    for (const d of t.store.listPending(a.id)) t.db.query("DELETE FROM deliveries WHERE id = ?").run(d.id);
    t.store.patchMember(a.id, { status: "idle" });
    expect(t.db.query("SELECT COUNT(*) n FROM turn_checkpoints").get()).toEqual({ n: 1 });
    write(t.work, { "later.txt": "a" });
    await settle(t, a);
    const items = await t.list(a);
    expect(items.map(i => [i.label, i.files, i.canRestore])).toEqual([["첫 일", 2, true]]);
    expect(paths(await t.plan(items[0]!.id))).toEqual(["gap.txt", "later.txt"]);
  });

  test("그사이 같은 폴더에서 일한 다른 팀장의 파일은 그대로 둔다. 겹치지 않은 앞뒤의 파일은 되돌린다", async () => {
    const t = await world({ worktrees: false, files: { "before.txt": "0", "theirs.txt": "0", "after.txt": "0" } }), a = await lead(t, "하나", "one"), b = await lead(t, "둘", "two");
    await t.begin(a, "하나의 일");
    write(t.work, { "before.txt": "a" });
    await leave(t, a);
    await t.turn(b, "둘의 일", () => write(t.work, { "theirs.txt": "b" }));
    write(t.work, { "after.txt": "a" });
    await settle(t, a);
    const [item] = await t.list(a), sheet = await t.plan(item!.id);
    expect({ restore: paths(sheet), keep: kept(sheet) }).toEqual({ restore: ["after.txt", "before.txt"], keep: { "theirs.txt": "together" } });
    expect((await t.list(b))[0]).toMatchObject({ canRestore: false, why: "together" });
  });

  test("한 시간을 넘긴 작업(개발 서버)이나 세션을 다시 연 뒤에는 잇지 않는다. 그사이 대표가 고친 파일을 되돌리지 않는다", async () => {
    const t = await world({ worktrees: false, files: { "mine.txt": "0", "hand.txt": "0" } }), a = await lead(t, "하나", "one");
    await t.begin(a, "서버 띄우기");
    write(t.work, { "mine.txt": "a" });
    await leave(t, a);
    write(t.work, { "hand.txt": "대표가 고침" });
    host(t).now = () => Date.now() + 61 * 60_000;
    await settle(t, a);
    const [item] = (await t.list(a)).filter(i => i.label === "서버 띄우기"), sheet = await t.plan(item!.id);
    expect(paths(sheet)).toEqual(["mine.txt"]);
    expect(Object.keys(kept(sheet))).toEqual(["hand.txt"]);
    // 재웠다 깨우면(새 터미널) 뒤 작업은 죽었다. 그 뒤의 끝은 앞 지시의 것이 아니다.
    await t.begin(a, "다른 일");
    write(t.work, { "mine.txt": "b" });
    await leave(t, a);
    t.db.query("UPDATE members SET pane_id = 'other' WHERE id = ?").run(a.id);
    write(t.work, { "hand.txt": "또 고침" });
    await settle(t, a);
    const [other] = (await t.list(a)).filter(i => i.label === "다른 일");
    expect(paths(await t.plan(other!.id))).toEqual(["mine.txt"]);
  });
});

describe("일하던 도중 폴더를 붙여 받은 팀장", () => {
  const attached = async () => {
    const t = await world({ files: { "first.txt": "0", "later.txt": "0" } }), added = await t.orch.addMember(t.project.id, { name: "검색 화면", handle: "find", cli: "claude", workspace: "shared" });
    await t.orch.pump(added.member.id);
    const member = t.store.requireMember(added.member.id);
    if (t.runner.isBusy(member.id)) await t.finish(member);
    await t.call(member, "workspace", {});
    return { t, member, wt: t.store.getWorktreeForMember(member.id)! };
  };
  test("뒤 작업이 고친 파일도 그 지시와 함께 되돌린다", async () => {
    const { t, member, wt } = await attached();
    await t.begin(member, "화면 고치기");
    write(wt.path, { "first.txt": "a" });
    await t.call(member, "post", { kind: "완료", title: "뒤에서 이어 합니다" });
    t.runner.busy.delete(member.id);
    t.runner.cb({ type: "turn_end", memberId: member.id, finalText: "", isError: false, reason: "claude_background_task" });
    await until(() => !t.runner.isBusy(member.id), "턴 끝"); await Bun.sleep(20); await t.orch.checkpoints.idle();
    write(wt.path, { "later.txt": "a" });
    t.runner.cb({ type: "turn_end", memberId: member.id, finalText: "", isError: false });
    await Bun.sleep(100); await t.orch.checkpoints.idle();
    const items = await t.list(member);
    expect(items.map(i => [i.label, i.files, i.canRestore])).toEqual([["화면 고치기", 2, true]]);
    expect(paths(await t.plan(items[0]!.id))).toEqual(["first.txt", "later.txt"]);
  });

  test("그 폴더를 다시 만들지 못해 프로젝트 폴더에서 일하면 거기의 변경을 저장하고 되돌린다", async () => {
    const { t, member, wt } = await attached();
    t.store.patchMember(member.id, { status: "asleep", paneId: null });
    expect((await t.orch.worktrees.withLock(t.project.id, 5_000, () => t.orch.worktrees.removeWorktree(t.store.getWorktree(wt.id)!, "safe"))).removed).toBe(true);
    // 그 자리에 다른 저장소가 있다.
    mkdirSync(wt.path, { recursive: true }); ok(wt.path, "init", "-q", "-b", "main"); write(wt.path, { "other.txt": "남의 것" });
    await t.begin(member, "프로젝트 폴더에서 고치기");
    write(t.work, { "first.txt": "b" });
    await t.finish(member);
    const items = await t.list(member);
    expect(items.map(i => [i.label, i.files, i.canRestore])).toEqual([["프로젝트 폴더에서 고치기", 1, true]]);
    expect(t.db.query("SELECT cwd, worktree_id FROM turn_checkpoints WHERE member_id = ? ORDER BY started_at DESC LIMIT 1").get(member.id)).toEqual({ cwd: t.work, worktree_id: null });
  });
});

test("앞을 저장하지 않고 시작한 턴(터미널에 직접 친 글)이 바꾼 파일을 다른 팀장의 것으로 보지 않는다", async () => {
  const t = await world({ worktrees: false, files: { "a.txt": "0", "b.txt": "0" } });
  const add = async (name: string, handle: string) => { const { member } = await t.orch.addMember(t.project.id, { name, handle }); await t.orch.pump(member.id); return t.store.requireMember(member.id); };
  const a = await add("하나", "one"), b = await add("둘", "two");
  await t.begin(a, "하나의 일");
  write(t.work, { "a.txt": "a", "b.txt": "b 가 터미널에서" });
  t.runner.cb({ type: "turn_end", memberId: b.id, finalText: "", isError: false });
  await until(() => !!t.db.query("SELECT 1 FROM turn_checkpoints WHERE member_id = ?").get(b.id), "일한 시간");
  await t.finish(a);
  const [item] = await t.list(a);
  expect(item).toMatchObject({ label: "하나의 일", canRestore: false, why: "together" });
});

test("건드리지 않는 것: 파일 자리의 폴더, 링크, 위 폴더가 링크, 안쪽 저장소, 큰 파일, 비밀 파일, 무시 파일, 대소문자만 바꾼 이름", async () => {
  const t = await world({ files: { "spot": "파일\n", "dir/in.txt": "0", "link-me.txt": "0", "Case.txt": "0", "ok.txt": "0" } });
  const { member, wt } = await t.add("정리", "tidy"), dir = wt.path;
  write(dir, { "big.bin": new Uint8Array(6 * 1024 * 1024), "server.pem": "키 0", "nested/x.txt": "0" });
  ok(join(dir, "nested"), "init", "-q");
  await t.turn(member, "이것저것", () => {
    write(dir, { "ok.txt": "1", "big.bin": new Uint8Array(6 * 1024 * 1024).fill(1), "server.pem": "키 1", "nested/x.txt": "1", ".env": "A=1", "huge.bin": new Uint8Array(60 * 1024 * 1024) });
    rmSync(join(dir, "spot")); write(dir, { "spot/inside.txt": "안" });
    rmSync(join(dir, "link-me.txt")); symlinkSync("ok.txt", join(dir, "link-me.txt"));
    ok(dir, "mv", "Case.txt", "case.txt");
  });
  const [item] = await t.list(member), sheet = await t.plan(item!.id);
  expect(paths(sheet)).toEqual(["ok.txt"]);
  expect(kept(sheet)).toEqual({ "spot": "folder", "spot/inside.txt": "folder", "link-me.txt": "link", "big.bin": "large", "huge.bin": "large", "server.pem": "missing", "Case.txt": "missing", "case.txt": "missing" });
  const before = files(dir);
  // 시트를 본 뒤 위 폴더를 링크로 바꿨다.
  await t.back(member);
  expect(files(dir)).toEqual({ ...before, "ok.txt": files(dir)["ok.txt"]! });
  expect(readFileSync(join(dir, "ok.txt"), "utf8")).toBe("0");

  await t.turn(member, "폴더 안을 고친다", () => write(dir, { "dir/in.txt": "1" }));
  const [next] = await t.list(member), ready = await t.plan(next!.id);
  expect(paths(ready)).toEqual(["dir/in.txt"]);
  const outside = join(t.home, "밖"); mkdirSync(outside); writeFileSync(join(outside, "in.txt"), "1");
  rmSync(join(dir, "dir"), { recursive: true }); symlinkSync(outside, join(dir, "dir"));
  expect((await t.restore(next!.id, ready.key)).status).toBe(409);
  expect(readFileSync(join(outside, "in.txt"), "utf8")).toBe("1");
});

test("무시 규칙이 풀려 드러난 파일과 안쪽 저장소였던 파일을 '새로 만든 파일'로 알고 지우지 않는다", async () => {
  const t = await world({ files: { ".gitignore": "*.log\n.env\n" } });
  const { member, wt } = await t.add("설정", "conf"), dir = wt.path;
  write(dir, { "오래된.log": "지우면 안 된다", "sub/오래된.txt": "이것도" });
  ok(join(dir, "sub"), "init", "-q");
  await t.turn(member, "규칙을 바꾼다", () => { write(dir, { ".gitignore": ".env\n", "new.txt": "새것" }); rmSync(join(dir, "sub/.git"), { recursive: true }); });
  const { sheet } = await t.back(member);
  expect(paths(sheet)).toEqual([".gitignore"]);
  expect(kept(sheet)).toEqual({ "오래된.log": "missing", "sub/오래된.txt": "missing", "new.txt": "missing" });
  expect(readFileSync(join(dir, "오래된.log"), "utf8")).toBe("지우면 안 된다");
  expect(readFileSync(join(dir, "sub/오래된.txt"), "utf8")).toBe("이것도");
  // 규칙을 더하기만 했으면 새 파일은 새것이다.
  await t.turn(member, "규칙을 더한다", () => { write(dir, { ".gitignore": `${readFileSync(join(dir, ".gitignore"), "utf8")}cache/\n`, "more.txt": "새것" }); });
  expect(paths((await t.back(member, "규칙을 더한다")).sheet)).toEqual([".gitignore", "more.txt"]);
  expect(existsSync(join(dir, "more.txt"))).toBe(false);
});

test("git add -f 로 드러난 옛 무시 파일을 '새로 만든 파일'로 알고 지우지 않는다. 커밋까지 했어도 같다", async () => {
  const t = await world({ files: { ".gitignore": "*.local\nprivate/\n" } });
  const { member, wt } = await t.add("강제로 더함", "force"), dir = wt.path, old = { "db.local": "옛 자료", "private/notes.md": "옛 메모", ":이상한 이름.local": "옛것" };
  write(dir, old);
  for (const save of [false, true]) {
    const label = save ? "커밋함" : "더하기만";
    await t.turn(member, label, () => {
      write(dir, { "new.txt": label });
      ok(dir, "--literal-pathspecs", "add", "-f", "--", ...Object.keys(old), "new.txt");
      if (save) ok(dir, "commit", "-qm", label);
    });
    const { sheet } = await t.back(member, label);
    expect(paths(sheet)).toEqual(["new.txt"]);
    expect(kept(sheet)).toEqual(Object.fromEntries(Object.keys(old).map(path => [path, "missing"])));
    for (const [path, text] of Object.entries(old)) expect(readFileSync(join(dir, path), "utf8")).toBe(text);
    if (save) await until(() => t.runner.isBusy(member.id), "커밋하라는 글").then(() => t.finish(member));
    ok(dir, "rm", "-rq", "--cached", "--ignore-unmatch", "--", "*.local", "private", "new.txt");
  }
  // 무시 규칙을 읽지 못하면 새 파일을 지우지 않는다.
  await t.turn(member, "읽지 못함", () => write(dir, { "last.txt": "새것" }));
  const run = t.git.run.bind(t.git);
  t.git.run = (cwd, args, options) => args[0] === "check-ignore" ? Promise.resolve({ code: 128, stdout: "", stderr: "fatal", timedOut: false }) : run(cwd, args, options);
  expect(await t.list(member)).toMatchObject([{ label: "읽지 못함", canRestore: false, why: "missing" }, {}, {}]);
});

test("줄바꿈·필터가 걸린 파일도 글자까지 같게 되돌리거나, 날것을 모르면 그대로 둔다. 필터는 돌리지 않는다", async () => {
  const t = await world();
  const { member, wt } = await t.add("변환", "eol"), dir = wt.path, ran = join(t.home, "ran");
  ok(t.work, "config", "filter.up.clean", `touch '${ran}'; tr a-z A-Z`); ok(t.work, "config", "filter.up.smudge", "tr A-Z a-z");
  write(dir, { ".gitattributes": "*.auto text=auto\n*.crlf text eol=crlf\n*.up filter=up\n*.id ident\n", "win.auto": "한 줄\r\n두 줄\r\n", "unix.auto": "한 줄\n", "w.crlf": "가\r\n나\r\n", "f.up": "abc\n", "raw.up": "abc\n", "v.id": "$Id$\n" });
  // 방금 쓴 파일은 git 이 내용을 다시 읽어 '바뀜'으로 볼 수 있다(그러면 날것을 저장한다). 여기서는 '안 바뀜'으로 보는 길을 본다.
  for (const path of ["f.up", "v.id"]) utimesSync(join(dir, path), 1_700_000_000, 1_700_000_000);
  ok(dir, "add", "-A"); ok(dir, "commit", "-qm", "변환"); rmSync(ran, { force: true });
  write(dir, { "raw.up": "커밋 안 한 abc\n" });
  const before = files(dir);
  await t.turn(member, "모두 고친다", () => write(dir, { "win.auto": "바뀜\n", "unix.auto": "바뀜\r\n", "w.crlf": "바뀜\n", "f.up": "바뀜", "raw.up": "바뀜", "v.id": "바뀜" }));
  expect(existsSync(ran)).toBe(false);
  const { sheet } = await t.back(member);
  expect(paths(sheet)).toEqual(["raw.up", "unix.auto", "w.crlf", "win.auto"]);
  expect(kept(sheet)).toEqual({ "f.up": "converted", "v.id": "converted" });
  const now = files(dir);
  for (const path of paths(sheet)) expect([path, now[path]]).toEqual([path, before[path]!]);
  expect(existsSync(ran)).toBe(false);
});

test("다른 팀장의 일을 합쳐 들어온 파일은 되돌리지 않는다", async () => {
  const t = await world({ files: { "a.txt": "0", "b.txt": "0" } });
  const { member, wt } = await t.add("화면", "ui");
  await t.turn(member, "합치고 고친다", () => {
    commit(t.work, { "b.txt": "남의 것", "other.txt": "남의 것" }, "본판에 들어온 것");
    commit(wt.path, { "a.txt": "1" }, "내 것");
    ok(wt.path, "merge", "-q", "--no-edit", "main");
    write(wt.path, { "c.txt": "1" });
  });
  const { sheet } = await t.back(member);
  expect(paths(sheet)).toEqual(["a.txt", "c.txt"]);
  expect(kept(sheet)).toEqual({ "b.txt": "together", "other.txt": "together" });
  expect(readFileSync(join(wt.path, "other.txt"), "utf8")).toBe("남의 것");
});

test("반영한 뒤에도 자기 일은 되돌릴 수 있고, 함께 들어온 다른 팀장의 일은 그대로 둔다", async () => {
  const t = await world({ pmMayMerge: true, files: { "a.txt": "0", "b.txt": "0" } });
  const one = await t.add("하나", "one"), two = await t.add("둘", "two");
  await t.turn(two.member, "둘의 일", () => { commit(two.wt.path, { "b.txt": "2" }, "둘"); });
  await t.turn(one.member, "하나의 일", () => { commit(one.wt.path, { "a.txt": "1" }, "하나"); });
  await t.call(t.lead, "team_merge", { member: "two" });
  await t.call(t.lead, "team_merge", { member: "one" });
  await until(() => head(one.wt.path) === head(t.work), "맞추기");
  const base = head(t.work), { sheet } = await t.back(one.member);
  expect(paths(sheet)).toEqual(["a.txt"]);
  expect(sheet).toMatchObject({ merged: true, committed: true });
  expect([readFileSync(join(one.wt.path, "a.txt"), "utf8"), readFileSync(join(one.wt.path, "b.txt"), "utf8"), head(t.work), head(one.wt.path)]).toEqual(["0", "2", base, base]);

  // 프로젝트 폴더를 함께 쓰는 팀장이 일하는 사이 서버가 반영한 파일은 그 팀장의 것이 아니다.
  t.store.setWorktreeAuto(t.project.id, { ok: false, code: "worktree_not_git", base: "main", at: 1 }); await projectFlows(t.store).set(t.project.id, { checkpoints: true });
  const shared = (await t.orch.addMember(t.project.id, { name: "공용", handle: "shared", workspace: "shared" })).member;
  await t.orch.pump(shared.id);
  await t.turn(shared, "공용의 일", async () => {
    write(t.work, { "c.txt": "공용" });
    commit(two.wt.path, { "b.txt": "3" }, "둘째");
    ok(t.work, "merge", "-q", "--no-ff", "--no-edit", two.wt.branch);
  });
  const mixed = await t.plan((await t.list(shared))[0]!.id);
  expect(paths(mixed)).toEqual(["c.txt"]);
  expect(kept(mixed)).toEqual({ "b.txt": "together" });
});

test("프로젝트 폴더에 앞으로만 옮겨 들어온 커밋(GitHub 에 맞추기, pull)은 그 팀장의 것이 아니다. 거기서 만든 커밋은 그 팀장의 것이다", async () => {
  const t = await world({ worktrees: false, files: { "a.txt": "0", "b.txt": "0" } }), other = join(t.home, "other");
  ok(t.home, "clone", "-q", t.work, other); ok(other, "config", "user.name", "남"); ok(other, "config", "user.email", "o@example.invalid");
  const { member } = await t.orch.addMember(t.project.id, { name: "공용", handle: "shared" });
  await t.orch.pump(member.id);
  commit(other, { "b.txt": "남", "pr.txt": "남" }, "합쳐진 PR (#1)");
  await t.turn(member, "공용의 일", () => {
    ok(t.work, "fetch", "-q", other, "main"); ok(t.work, "merge", "-q", "--ff-only", "FETCH_HEAD");
    commit(t.work, { "a.txt": "1" }, "내 커밋"); write(t.work, { "c.txt": "1" });
  });
  const { sheet } = await t.back(member);
  expect(paths(sheet)).toEqual(["a.txt", "c.txt"]);
  expect(kept(sheet)).toEqual({ "b.txt": "together", "pr.txt": "together" });
  expect([readFileSync(join(t.work, "b.txt"), "utf8"), readFileSync(join(t.work, "pr.txt"), "utf8")]).toEqual(["남", "남"]);
  // pull --rebase 로 자기 커밋을 다시 얹어도 자기 것은 되돌릴 수 있다.
  commit(other, { "b.txt": "남 2" }, "합쳐진 PR (#2)");
  ok(t.work, "add", "-A"); ok(t.work, "commit", "-qm", "정리"); ok(t.work, "fetch", "-q", other, "main");
  await t.turn(member, "다시 얹기", () => { commit(t.work, { "d.txt": "1" }, "넷"); ok(t.work, "rebase", "-q", "FETCH_HEAD"); });
  const again = await t.plan((await t.list(member))[0]!.id);
  expect([paths(again).includes("d.txt"), kept(again)["b.txt"]]).toEqual([true, "together"]);
});

test("0600 이던 파일은 지운 뒤 되살려도, 지웠다 다시 만든 뒤 되돌려도 0600 이다", async () => {
  const t = await world({ files: { "a.txt": "0" } });
  const { member, wt } = await t.add("권한", "perm"), dir = wt.path, perm = (path: string) => (statSync(join(dir, path)).mode & 0o777).toString(8);
  write(dir, { "gone.txt": "나만", "again.txt": "나만", "tool.sh": "x" }); chmodSync(join(dir, "gone.txt"), 0o600); chmodSync(join(dir, "again.txt"), 0o600); chmodSync(join(dir, "tool.sh"), 0o700);
  const before = files(dir);
  await t.turn(member, "지운다", () => { for (const path of ["gone.txt", "again.txt", "tool.sh", "a.txt"]) rmSync(join(dir, path)); write(dir, { "again.txt": "새 내용" }); });
  const after = files(dir), { result } = await t.back(member);
  expect([perm("gone.txt"), perm("again.txt"), perm("tool.sh"), perm("a.txt")]).toEqual(["600", "600", "700", "644"]);
  expect(files(dir)).toEqual(before);
  expect((await t.undo(result.id)).status).toBe(200);
  expect(files(dir)).toEqual(after);
});

test("무작위 변경 200번: 되돌리면 처음과, 취소하면 바꾼 뒤와 글자까지 같다", async () => {
  const t = await world({ files: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`src/${i % 5}/파일 ${i}.txt`, `${i}\n`.repeat(i + 1)])) });
  const { member, wt } = await t.add("무작위", "rand"), dir = wt.path;
  let seed = 20_261_224;
  const next = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff; return seed % n; };
  const bytes = () => Uint8Array.from({ length: next(400) }, () => next(256));
  for (let i = 0; i < 20; i++) write(dir, { [`새 ${i}/x.bin`]: bytes() });
  const change = () => {
    const all = Object.keys(files(dir)).filter(p => !p.startsWith(".")), path = all[next(all.length)]!;
    switch (next(5)) {
      case 0: rmSync(join(dir, path)); break;
      case 1: chmodSync(join(dir, path), statSync(join(dir, path)).mode & 0o100 ? 0o644 : 0o755); break;
      case 2: write(dir, { [`만듦 ${next(20)}/${next(50)}.txt`]: bytes() }); break;
      default: writeFileSync(join(dir, path), bytes());
    }
  };
  for (let round = 0; round < 4; round++) {
    const before = files(dir), state = gitState(dir);
    await t.turn(member, `무작위 ${round}`, () => { for (let i = 0; i < 50; i++) change(); });
    const after = files(dir), { result } = await t.back(member, `무작위 ${round}`);
    expect(files(dir)).toEqual(before);
    expect((await t.undo(result.id)).status).toBe(200);
    expect(files(dir)).toEqual(after);
    expect(gitState(dir)).toEqual(state);
  }
});

test("도중에 멈춰도 앞이나 뒤 가운데 하나다: 쓰다 실패하면 돌려놓고, 죽었다 켜지면 우리가 쓴 그대로인 파일만 돌려놓는다", async () => {
  const t = await world({ files: { "a.txt": "0", "b/b.txt": "0", "c.txt": "0" } });
  const { member, wt } = await t.add("중단", "stop"), dir = wt.path;
  await t.turn(member, "고친다", () => { write(dir, { "a.txt": "1", "b/b.txt": "1", "d.txt": "1" }); rmSync(join(dir, "c.txt")); });
  const after = files(dir), [item] = await t.list(member);
  // 쓸 수 없는 폴더에서 실패한다.
  chmodSync(join(dir, "b"), 0o555);
  const failed = await t.restore(item!.id, (await t.plan(item!.id)).key);
  chmodSync(join(dir, "b"), 0o755);
  expect(await code(failed)).toEqual({ status: 409, code: "restore_save_failed" });
  expect(files(dir)).toEqual(after);

  // 되돌리기를 끝낸 뒤 '하던 중'으로 돌려 놓고 반만 되돌린 모양을 만든다: a·c·d 는 바꿨고 b 는 아직이다.
  const { result } = await t.back(member);
  write(dir, { "b/b.txt": "1", "d.txt": "그 뒤에 만든 것" });
  writeFileSync(join(dir, `.iamceo-restore-${result.id}-0`), "쓰다 만 것");
  t.db.query("UPDATE restores SET state = 'running' WHERE id = ?").run(result.id);
  await t.orch.checkpoints.recover();
  expect(t.db.query("SELECT state FROM restores WHERE id = ?").get(result.id)).toEqual({ state: "failed" });
  expect(files(dir)).toEqual({ ...after, "d.txt": files(dir)["d.txt"]! });
  expect(readFileSync(join(dir, "d.txt"), "utf8")).toBe("그 뒤에 만든 것");
  expect(await code(await t.undo(result.id))).toEqual({ status: 409, code: "restore_unavailable" });
});

test("앞 상태로 돌려놓지도 못하고 멈추면 일부가 바뀌었다고 알리고, 다시 되돌리기 전에 그것부터 돌려놓는다", async () => {
  const t = await world({ files: { "a.txt": "0", "b/b.txt": "0" } });
  const { member, wt } = await t.add("반만", "half"), dir = wt.path, before = files(dir);
  await t.turn(member, "고친다", () => write(dir, { "a.txt": "1", "b/b.txt": "1" }));
  const [item] = await t.list(member), { key } = await t.plan(item!.id), bytes = t.git.bytes.bind(t.git);
  // 새 내용을 준비하는 사이 뒤의 파일이 바뀌고, 이미 바꾼 앞의 파일을 돌려놓을 내용도 읽지 못한다.
  let reads = 0;
  t.git.bytes = async (cwd, args, options) => { if (++reads > 2) return null; write(dir, { "b/b.txt": "그사이" }); return bytes(cwd, args, options); };
  expect(await code(await t.restore(item!.id, key))).toEqual({ status: 409, code: "restore_stopped" });
  const now = () => [readFileSync(join(dir, "a.txt"), "utf8"), readFileSync(join(dir, "b/b.txt"), "utf8")];
  expect(now()).toEqual(["0", "그사이"]);
  write(dir, { "b/b.txt": "1" });
  // 아직 돌려놓지 못하면 새로 되돌리지도 않는다.
  expect(await code(await t.restore(item!.id, key))).toEqual({ status: 409, code: "restore_stopped" });
  expect(now()).toEqual(["0", "1"]);
  t.git.bytes = bytes;
  expect((await t.restore(item!.id, key)).status).toBe(200);
  expect(files(dir)).toEqual(before);
  expect(t.db.query("SELECT state, COUNT(*) n FROM restores GROUP BY state ORDER BY state").all()).toEqual([{ state: "done", n: 1 }, { state: "failed", n: 1 }]);
});

test("반만 바꾸고 멈춘 뒤 목록이나 계획을 다시 읽으면 그것부터 돌려놓고 셈한다", async () => {
  const t = await world({ files: { "a.txt": "0", "b/b.txt": "0" } });
  const { member, wt } = await t.add("다시 열기", "again"), dir = wt.path;
  await t.turn(member, "고친다", () => write(dir, { "a.txt": "1", "b/b.txt": "1" }));
  const [item] = await t.list(member), first = await t.plan(item!.id), bytes = t.git.bytes.bind(t.git);
  let reads = 0;
  t.git.bytes = async (cwd, args, options) => { if (++reads > 2) return null; write(dir, { "b/b.txt": "그사이" }); return bytes(cwd, args, options); };
  expect(await code(await t.restore(item!.id, first.key))).toEqual({ status: 409, code: "restore_stopped" });
  write(dir, { "b/b.txt": "1" });
  // 아직 돌려놓지 못하면 목록은 있는 그대로 답한다.
  expect(await t.list(member)).toHaveLength(1);
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("0");
  t.git.bytes = bytes;
  expect(await t.list(member)).toEqual([item!]);
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("1");
  expect(await t.plan(item!.id)).toEqual(first);
  expect((await t.restore(item!.id, first.key)).status).toBe(200);
});

test("서버가 죽는 순간마다: 별도 프로세스를 강제로 끝내고 복구하면 앞이나 뒤와 같다", async () => {
  const t = await world({ files: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f/${i}.txt`, `앞 ${i}`])) });
  const { member, wt } = await t.add("강제 종료", "kill"), dir = wt.path;
  const before = files(dir);
  await t.turn(member, "고친다", () => write(dir, Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f/${i}.txt`, `뒤 ${i}`]))));
  const after = files(dir), [item] = await t.list(member), row = t.db.query<{ pre_tree: string; post_tree: string }, [string]>("SELECT pre_tree, post_tree FROM turn_checkpoints WHERE id = ?").get(item!.id)!;
  const ids = (tree: string) => new Map(ok(dir, "ls-tree", "-r", tree, "f/").split("\n").map(l => { const [meta, path] = l.split("\t"); return [path!, meta!.split(" ")[2]!] as const; }));
  const [old, now] = [ids(row.pre_tree), ids(row.post_tree)];
  const swaps = [...old].sort(([a], [b]) => Number(b === "f/0.txt") - Number(a === "f/0.txt")).map(([path, sha]) => ({ path, from: { mode: "100644", sha: now.get(path)! }, to: { mode: "100644", sha } }));
  const list = join(t.home, "swaps.json"), script = join(t.home, "swap.ts"), root = join(import.meta.dir, "..");
  writeFileSync(list, JSON.stringify(swaps));
  writeFileSync(script, `import { swapFiles } from "${root}/server/restore-files.ts"; import { WorktreeGit } from "${root}/server/worktrees.ts";
    await swapFiles(new WorktreeGit(), ${JSON.stringify(dir)}, "kill-test", JSON.parse(await Bun.file(${JSON.stringify(list)}).text())); console.log("끝");`);
  let partly = 0;
  // 임시 파일을 쓰는 동안(temp)과 하나씩 바꾸는 동안(swap)에 죽인다. 바꾸는 일은 몇십 ms 라 첫 파일이 바뀐 것을 보자마자 죽인다.
  // 마지막(null)은 죽이지 않고 스스로 끝나기를 기다린다: 몇 초를 정해 두면 부하가 걸렸을 때 다 바꾸기 전에 죽인다.
  for (const [phase, wait] of [["temp", 0], ["temp", 50], ["swap", 0], ["swap", 0], ["swap", 2], ["swap", 4], ["swap", 8], ["swap", null]] as const) {
    const child = Bun.spawn([process.execPath, script], { stdout: "ignore", stderr: "ignore" });
    const began = () => phase === "temp" ? readdirSync(join(dir, "f")).some(n => n.startsWith(".iamceo-restore-")) : readFileSync(join(dir, "f/0.txt"), "utf8") === "앞 0";
    while (child.exitCode === null && !began()) await Bun.sleep(0);
    if (wait === null) expect(await child.exited).toBe(0);
    else { if (wait) await Bun.sleep(wait); child.kill("SIGKILL"); await child.exited; }
    const now = files(dir), swapped = Object.keys(after).filter(path => path.startsWith("f/") && now[path] === before[path]).length;
    if (swapped > 0 && swapped < 300) partly++;
    if (wait === null) expect(swapped).toBe(300);
    t.db.query("INSERT OR REPLACE INTO restores VALUES ('kill-test', ?, ?, ?, 't', ?, 'running', 1, NULL)").run(t.project.id, item!.id, dir, JSON.stringify({ member: member.id, files: swaps }));
    await t.orch.checkpoints.recover();
    expect(files(dir)).toEqual(after);
  }
  expect(partly).toBeGreaterThan(0);
  t.db.query("DELETE FROM restores").run();
  expect(readdirSync(join(dir, "f")).length).toBe(300);
});

test("앞을 제때 저장하지 못하면 턴을 붙들지 않고 되돌릴 수 없는 것으로 둔다. 서버가 다시 켜진 사이의 턴도 그렇다", async () => {
  const t = await world({ files: { "a.txt": "0" } });
  const { member, wt } = await t.add("느림", "slow"), box = t.orch.checkpoints as unknown as { host: { preWaitMs?: number }; snapshot(dir: string, id: string): Promise<unknown> };
  const real = box.snapshot.bind(box);
  box.host.preWaitMs = 20;
  box.snapshot = async (dir, id) => { await Bun.sleep(200); return real(dir, id); };
  await t.turn(member, "느린 앞", () => write(wt.path, { "a.txt": "1" }));
  box.host.preWaitMs = 60_000; box.snapshot = real;
  expect(await t.list(member)).toMatchObject([{ label: "느린 앞", canRestore: false, why: "missing" }]);
  await t.begin(member, "켜는 사이");
  write(wt.path, { "a.txt": "2" });
  await t.orch.checkpoints.recover();
  await t.finish(member);
  expect((await t.list(member))[0]).toMatchObject({ label: "켜는 사이", canRestore: false, why: "missing" });
  await t.turn(member, "그다음", () => write(wt.path, { "a.txt": "3" }));
  await t.back(member, "그다음");
  expect(readFileSync(join(wt.path, "a.txt"), "utf8")).toBe("2");
});

test("앞을 저장하지 않은 폴더에서도, 기다리는 사이 재웠으면 글을 넣지 않는다", async () => {
  const t = await world({ files: { "a.txt": "0" } });
  const { member } = await t.add("잠듦", "nap"), sent = t.runner.sent.length, begin = t.orch.checkpoints.begin.bind(t.orch.checkpoints);
  t.orch.checkpoints.begin = async () => { t.store.patchMember(member.id, { status: "asleep" }); return null; };
  t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "instruction", text: "[총괄]\n할 일: 재우기 직전", wake: true });
  await t.orch.pump(member.id);
  t.orch.checkpoints.begin = begin;
  expect([t.runner.sent.length, t.store.listPending(member.id).map(d => d.status), t.store.requireMember(member.id).status]).toEqual([sent, ["queued"], "asleep"]);
});

test("바뀐 것이 없는 턴은 남기지 않는다. 넣지 못한 턴도 그렇다. rebase 중이면 하지 않는다", async () => {
  const t = await world({ files: { "a.txt": "0" } });
  const { member, wt } = await t.add("묻기", "ask");
  await t.turn(member, "읽기만", () => {});
  expect(await t.list(member)).toEqual([]);
  expect(t.refs()).toEqual([]);
  const send = t.runner.send.bind(t.runner);
  t.runner.send = async () => ({ ok: false, reason: "not_ready", retryable: false, deliveryEffect: "not_written" }) as never;
  t.store.enqueue({ projectId: t.project.id, memberId: member.id, kind: "instruction", text: "[총괄]\n할 일: 못 넣음", wake: true });
  await t.orch.pump(member.id); await t.orch.checkpoints.idle();
  expect(t.db.query("SELECT COUNT(*) n FROM turn_checkpoints").get()).toEqual({ n: 0 });
  expect(t.refs()).toEqual([]);
  t.runner.send = send;
  for (const d of t.store.listPending(member.id)) t.db.query("DELETE FROM deliveries WHERE id = ?").run(d.id);
  t.store.patchMember(member.id, { status: "idle" });
  await t.turn(member, "고친다", () => write(wt.path, { "a.txt": "1" }));
  const [item] = await t.list(member), sheet = await t.plan(item!.id), marker = join(ok(wt.path, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD");
  writeFileSync(marker, head(wt.path));
  expect(await code(await t.restore(item!.id, sheet.key))).toEqual({ status: 409, code: "restore_in_progress" });
  rmSync(marker);
  expect(readFileSync(join(wt.path, "a.txt"), "utf8")).toBe("1");
});

test("보관: 100개와 14일, ref 가 없으면 expired, 저장 공간이 모자라면 알린다. 프로젝트를 지우면 ref 도 지운다", async () => {
  const t = await world({ files: { "a.txt": "0" } });
  const { member, wt } = await t.add("보관", "keep");
  await t.turn(member, "하나", () => write(wt.path, { "a.txt": "1" }));
  await t.turn(member, "둘", () => write(wt.path, { "a.txt": "2" }));
  expect(t.refs().length).toBe(4);
  t.db.query("UPDATE turn_checkpoints SET started_at = started_at - ? WHERE label = '하나'").run(15 * 86_400_000);
  expect(await t.orch.checkpoints.sweep()).toBe(1);
  expect(t.refs().length).toBe(2);
  const [two] = await t.list(member);
  for (const ref of t.refs()) ok(t.work, "update-ref", "-d", ref);
  ok(t.work, "gc", "-q", "--prune=now");
  expect(await t.list(member)).toMatchObject([{ id: two!.id, canRestore: false, why: "expired" }]);
  const box = t.orch.checkpoints as unknown as { host: { freeBytes(path: string): number } }, free = box.host.freeBytes;
  box.host.freeBytes = () => 1024;
  await t.turn(member, "공간 없음", () => write(wt.path, { "a.txt": "3" }));
  box.host.freeBytes = free;
  expect((await t.list(member))[0]).toMatchObject({ label: "공간 없음", canRestore: false, why: "missing", note: expect.stringContaining("저장 공간") });
  await t.turn(member, "셋", () => write(wt.path, { "a.txt": "4" }));
  expect(t.refs().length).toBeGreaterThan(0);
  await t.orch.checkpoints.forgetProject(t.project.id);
  expect(t.refs()).toEqual([]);
});

test("꺼진 프로젝트와 쓰지 않는 서버는 저장소에 아무것도 하지 않는다. 총괄의 턴도 저장하지 않는다", async () => {
  const t = await world({ files: { "a.txt": "0" } });
  const { member, wt } = await t.add("끔", "off");
  await projectFlows(t.store).set(t.project.id, { checkpoints: false });
  await t.turn(member, "고친다", () => write(wt.path, { "a.txt": "1" }));
  expect(await t.list(member)).toEqual([]);
  await projectFlows(t.store).set(t.project.id, { checkpoints: true });
  t.store.enqueue({ projectId: t.project.id, memberId: t.lead.id, kind: "system", text: "[시스템] 확인", wake: true });
  void t.orch.pump(t.lead.id);
  await until(() => t.runner.sent.some(s => s.memberId === t.lead.id && s.text.includes("확인")), "총괄 턴");
  await t.endTurn(t.lead);
  const box = t.orch.checkpoints as unknown as { host: { writable(): boolean } };
  box.host.writable = () => false;
  await t.turn(member, "시험 서버", () => write(wt.path, { "a.txt": "2" }));
  expect(t.db.query("SELECT COUNT(*) n FROM turn_checkpoints").get()).toEqual({ n: 0 });
  expect(t.refs()).toEqual([]);
});

test("프로젝트가 저장소의 안쪽 폴더면 바깥 .gitignore 가 바뀌어 드러난 옛 파일도 지우지 않는다", async () => {
  const t = await world({ worktrees: false, files: { ".gitignore": "*.local\n", "앱/안/a.txt": "0" } }), inner = join(t.work, "앱/안");
  t.db.query("UPDATE projects SET cwd = ? WHERE id = ?").run(inner, t.project.id);
  const { member } = await t.orch.addMember(t.project.id, { name: "안쪽", handle: "inner" });
  t.db.query("UPDATE members SET cwd = ? WHERE id = ?").run(inner, member.id);
  await t.orch.pump(member.id);
  const me = t.store.requireMember(member.id);
  write(inner, { "db.local": "옛 자료", "둘.other": "옛것" });
  write(t.work, { "앱/.gitignore": "*.other\n" });
  for (const [label, path, old] of [["맨 위", ".gitignore", "db.local"], ["가운데", "앱/.gitignore", "둘.other"]] as const) {
    await t.turn(me, label, () => write(t.work, { [path]: "", "앱/안/a.txt": label }));
    const { sheet } = await t.back(me, label);
    expect([paths(sheet), kept(sheet)]).toEqual([["a.txt"], { [old]: "missing" }]);
    expect(existsSync(join(inner, old))).toBe(true);
  }
});

test("프로젝트 폴더가 저장소의 안쪽 폴더여도 그 폴더의 파일만 저장하고 되돌린다", async () => {
  const t = await world({ worktrees: false, files: { "앱/a.txt": "0", "밖.txt": "0", "앱/.gitattributes": "*.txt text=auto\n" } }), inner = join(t.work, "앱");
  t.db.query("UPDATE projects SET cwd = ? WHERE id = ?").run(inner, t.project.id);
  const { member } = await t.orch.addMember(t.project.id, { name: "안쪽", handle: "inner" });
  t.db.query("UPDATE members SET cwd = ? WHERE id = ?").run(inner, member.id);
  await t.orch.pump(member.id);
  await t.turn(t.store.requireMember(member.id), "고친다", () => write(t.work, { "앱/a.txt": "1", "앱/새.txt": "1", "밖.txt": "1" }));
  const { sheet } = await t.back(t.store.requireMember(member.id));
  expect(paths(sheet)).toEqual(["a.txt", "새.txt"]);
  expect(readFileSync(join(inner, "a.txt"), "utf8")).toBe("0");
  expect(readFileSync(join(t.work, "밖.txt"), "utf8")).toBe("1");
});

test("백업을 복원하면 저장한 폴더의 경로도 프로젝트와 같은 규칙으로 옮긴다", () => {
  const runtime = createIsolatedRuntime();
  closers.push(() => runtime.stop());
  const home = runtime.paths.iamceoHome, at = "2026-12-20T00:00:00.000Z";
  writeFileSync(join(home, "config.json"), JSON.stringify({ accessCode: "fixture-secret", port: 0, hosts: ["127.0.0.1"] }), { mode: 0o600 });
  const db = openDb(join(home, "iamceo.db"));
  db.query("INSERT INTO projects (id,name,cwd,runner_enabled,created_at,updated_at) VALUES ('p','되돌리기',?,1,?,?)").run(join(home, "work"), at, at);
  db.query("INSERT INTO turn_checkpoints (id, project_id, member_id, member_name, cwd, label, state, started_at) VALUES ('ck', 'p', 'm', 'x', ?, 'x', 'closed', 1)").run(join(home, "work"));
  db.query("INSERT INTO restores VALUES ('rs', 'p', 'ck', ?, 't', '[]', 'done', 1, 2)").run("/바깥/폴더");
  db.close();
  const destination = join(runtime.dir, "restored");
  restoreBackup({ snapshotDir: createBackup({ home, backupDir: join(runtime.dir, "backups"), now: new Date(at) }).directory, destinationHome: destination });
  const restored = new Database(join(destination, "iamceo.db"), { readonly: true });
  closers.push(() => restored.close());
  expect(restored.query("SELECT cwd FROM turn_checkpoints").get()).toEqual({ cwd: join(destination, "work") });
  expect(restored.query("SELECT cwd FROM restores").get()).toEqual({ cwd: "/바깥/폴더" });
});

test("지난 지시의 바뀐 파일을 변경 보기로 연다(turn:<id>)", async () => {
  const t = await world({ files: { "a.txt": "앞\n" } });
  const { member, wt } = await t.add("보기", "view");
  await t.turn(member, "고친다", () => write(wt.path, { "a.txt": "뒤\n", "b.txt": "새것\n" }));
  write(wt.path, { "a.txt": "그 뒤에 고침\n" });
  const [item] = await t.list(member), r = await t.http("GET", `changes/${wt.id}?scope=turn:${item!.id}`);
  expect(r.status).toBe(200);
  const set = await r.json() as { key: string; files: { path: string; status: string }[] };
  expect(set.files.map(f => [f.path, f.status])).toEqual([["a.txt", "modified"], ["b.txt", "added"]]);
  const file = await (await t.http("GET", `changes/${wt.id}/file?key=${encodeURIComponent(set.key)}&path=a.txt`)).json() as { hunks: { lines: { t: string; s: string }[] }[] };
  expect(file.hunks[0]!.lines.map(l => l.t + l.s)).toEqual(["-앞", "+뒤"]);
  expect((await t.http("GET", `changes/project?scope=turn:${item!.id}`)).status).toBe(404);
});

test("지시의 이름: 지시의 할 일, 없으면 대표 글, 그다음은 깨운 글의 첫 줄", () => {
  const of = (...d: [string, string][]) => turnLabel(d.map(([kind, text]) => ({ kind, text, wake: true }) as never));
  expect(of(["system", "[시스템] 알림"], ["instruction", "[총괄] 화면에게\n할 일: 버튼을 고친다\n| 자세히"])).toBe("버튼을 고친다");
  expect(of(["user_message", "[대표 직접] \"색을 바꿔 줘\"\n#m_1"])).toBe("색을 바꿔 줘");
  expect(of(["system", "[시스템] 다시 시작"])).toBe("다시 시작");
  expect(of()).toBe("");
});

test("추적하지 않는 파일이 너무 많은 폴더는 저장하지 않고 까닭을 보인다. 그동안은 턴마다 세지 않고, 정리한 뒤 목록을 열면 다시 저장한다", async () => {
  const t = await world({ files: { "a.txt": "0\n" } });
  const { member, wt } = await t.add("자료", "data"), dir = wt.path;
  const deep = t.orch.checkpoints as unknown as { host: { untrackedMax?: number }; snapshot: (...args: unknown[]) => Promise<unknown> };
  deep.host.untrackedMax = 5;
  const real = deep.snapshot; let shots = 0;
  deep.snapshot = function (this: unknown, ...args: unknown[]) { shots++; return real.apply(t.orch.checkpoints, args); };
  write(dir, Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`dump/${i}.txt`, `${i}`])));
  await t.turn(member, "첫 지시", () => write(dir, { "a.txt": "1\n" }));
  await t.turn(member, "둘째 지시", () => write(dir, { "a.txt": "2\n" }));
  // 처음 한 번만 세고 나머지 앞뒤는 건너뛴다.
  expect(shots).toBe(1);
  const items = await t.list(member);
  expect(items.map(i => i.label)).toEqual(["둘째 지시", "첫 지시"]);
  for (const item of items) { expect(item).toMatchObject({ canRestore: false, why: "missing" }); expect(item.note).toContain("너무 많아"); }
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("2\n");
  // 무시 목록에 넣고 목록을 열면(다시 센다) 다음 지시부터 저장한다.
  write(dir, { ".gitignore": "dump/\n" });
  await t.list(member);
  await t.turn(member, "셋째 지시", () => write(dir, { "a.txt": "3\n" }));
  expect((await t.list(member))[0]).toMatchObject({ label: "셋째 지시", files: 1, canRestore: true });
});

test("턴 앞의 상한을 넘겨 늦게 알아도 너무 많다는 까닭은 턴이 끝날 때 남는다", async () => {
  const t = await world({ files: { "a.txt": "0\n" } });
  const { member, wt } = await t.add("자료", "data");
  const host = (t.orch.checkpoints as unknown as { host: { untrackedMax?: number; preWaitMs?: number } }).host;
  host.untrackedMax = 2; host.preWaitMs = 0;
  write(wt.path, { "1.txt": "1", "2.txt": "2", "3.txt": "3" });
  await t.turn(member, "늦은 지시", () => write(wt.path, { "a.txt": "1\n" }));
  expect((await t.list(member))[0]).toMatchObject({ label: "늦은 지시", canRestore: false, why: "missing", note: expect.stringContaining("너무 많아") });
});
