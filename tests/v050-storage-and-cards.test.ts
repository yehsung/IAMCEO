// 0.5.0 나쁜 날·처음 쓰는 사람 점검: 디스크가 꽉 차 멈춘 팀장 잇기, 켜지 못한 까닭, 승인 카드 제목의 파일 이름, 폴더 목록의 iCloud Drive, 옛 실행기의 총괄.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isResumeText, storageError, STORAGE_RESUME_TEXT } from "../server/api-outage.ts";
import { Bus } from "../server/bus.ts";
import { openDb, openFailure } from "../server/db.ts";
import { Store } from "../server/store.ts";
import { DISK_CRITICAL_BYTES, DISK_RECOVERED_BYTES, SystemWatch } from "../server/system-watch.ts";
import { describeToolTargets, titleTargets } from "../server/tool-permission.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { coreSetup } from "./fixtures/core-harness.ts";
import { folderFixture } from "./folder-fixture.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const timings = { tickMs: 100, healthMs: 40, retryMs: 30, restartWakeGapMs: 0, restartWakePollMs: 15 };

describe("디스크가 꽉 차 멈춘 팀장", () => {
  test("쉬운 말로 알리고, 자리가 돌아오면 이어가기를 한 번 넣는다. 그사이 다시 일한 팀장에게는 넣지 않는다", async () => {
    const t = await coreSetup({ timings });
    cleanups.push(() => t.close());
    const stopped = await t.orch.createMember(t.project.id, { name: "결제 연동" }), revived = await t.orch.createMember(t.project.id, { name: "문서 정리" });
    for (const m of [stopped, revived]) await t.orch.sendUserMessage(t.project.id, { text: "보고서를 써 줘 @fake:error=ENOSPC:no-space-left-on-device,write", targetMemberId: m.id });
    for (const m of [stopped, revived]) {
      await t.waitFor("오류", () => t.member(m.id).status === "error");
      expect(t.member(m.id)).toMatchObject({ lastError: ERROR_CODES.last_error_storage_full.ko, lastErrorCode: "last_error_storage_full" });
    }
    await t.orch.sendUserMessage(t.project.id, { text: "다시 해 줘", targetMemberId: revived.id });
    await t.waitFor("다시 일함", () => t.member(revived.id).status === "idle");
    t.orch.continueAfterStorage(); t.orch.continueAfterStorage();
    await t.waitFor("이어서 끝냄", () => t.member(stopped.id).status === "idle");
    const resumes = t.store.listDeliveries(t.project.id).filter(d => d.text === STORAGE_RESUME_TEXT);
    expect(resumes.map(d => [d.memberId, d.status])).toEqual([[stopped.id, "delivered"]]);
    expect(t.member(stopped.id).lastError).toBeNull();
    expect(isResumeText(STORAGE_RESUME_TEXT)).toBe(true);
  }, 60_000);

  test("조금만 비워도, 할 일이 열리기 전에 비워도 잇는다. 또 가득 차면 되풀이하지 않고 넉넉해질 때를 기다린다", async () => {
    const t = await coreSetup({ timings });
    cleanups.push(() => t.close());
    const GB = 1024 ** 3, m = await t.orch.createMember(t.project.id, { name: "결제 연동" });
    let free = 12 * GB;
    const watch = new SystemWatch({ store: t.store, home: "/fake", disk: () => ({ freeBytes: free, totalBytes: 500 * GB }), engineFault: () => null, notify: () => {}, intervalMs: 0,
      onDiskRecovered: () => t.orch.continueAfterStorage(), onDiskRoom: () => t.orch.continueAfterStorage(false) });
    const fill = async () => {
      await t.orch.sendUserMessage(t.project.id, { text: "써 줘 @fake:error=ENOSPC:no-space-left-on-device,write", targetMemberId: m.id });
      await t.waitFor("오류", () => t.member(m.id).status === "error");
    };
    const resumes = () => t.store.listDeliveries(t.project.id).filter(d => d.text === STORAGE_RESUME_TEXT).length;
    await fill();
    free = 1 * GB; watch.tick(); expect(resumes()).toBe(0);
    free = 12 * GB; watch.tick(); expect(resumes()).toBe(1);
    await t.waitFor("이어서 끝냄", () => t.member(m.id).status === "idle");
    await fill(); watch.tick(); watch.tick(); expect(resumes()).toBe(1);
    free = DISK_RECOVERED_BYTES + 1; watch.tick(); expect(resumes()).toBe(2);
  }, 60_000);

  test("서버를 다시 켜 오류 표시가 지워졌어도, 재워 두었어도 잇는다. 재운 팀장은 깨우지 않고 깨어날 때 먼저 잇는다", async () => {
    let t = await coreSetup({ timings });
    cleanups.push(() => t.close());
    const stopped = await t.orch.createMember(t.project.id, { name: "결제 연동" }), slept = await t.orch.createMember(t.project.id, { name: "문서 정리" }), crashed = await t.orch.createMember(t.project.id, { name: "검색 개선" });
    for (const m of [stopped, slept, crashed]) {
      await t.orch.sendUserMessage(t.project.id, { text: "보고서를 써 줘 @fake:error=ENOSPC:no-space-left-on-device,write", targetMemberId: m.id });
      await t.waitFor("오류", () => t.member(m.id).status === "error");
    }
    await t.orch.sleepMember(slept.id);
    // Mac 을 다시 시작하면 터미널이 사라지고 오류 글은 '재시작으로 꺼짐'으로 바뀐다.
    t.core.exit(stopped.id, null as never, "holder_lost");
    await t.waitFor("꺼짐", () => t.member(stopped.id).lastErrorCode !== "last_error_storage_full");
    t = await t.restart();
    await t.waitFor("다시 열림", () => t.member(stopped.id).status === "idle" && t.member(stopped.id).lastError === null);
    const resumes = (id: string) => t.store.listDeliveries(t.project.id).filter(d => d.memberId === id && d.text === STORAGE_RESUME_TEXT).map(d => d.status);
    t.core.exit(crashed.id, 1);
    await t.waitFor("CLI 가 꺼짐", () => t.member(crashed.id).status === "offline");
    t.orch.continueAfterStorage(); t.orch.continueAfterStorage();
    await t.waitFor("꺼진 팀장도 다시 열어 이음", () => resumes(crashed.id)[0] === "delivered" && t.member(crashed.id).status === "idle");
    await t.waitFor("이어서 끝냄", () => resumes(stopped.id)[0] === "delivered" && t.member(stopped.id).status === "idle");
    expect([resumes(stopped.id), resumes(slept.id), t.member(slept.id).status]).toEqual([["delivered"], [], "asleep"]);
    await t.orch.sendUserMessage(t.project.id, { text: "이제 새 일을 해 줘", targetMemberId: slept.id });
    await t.waitFor("깨어나 이음", () => resumes(slept.id)[0] === "delivered" && t.member(slept.id).status === "idle");
    t.orch.continueAfterStorage(); await Bun.sleep(300);
    expect([stopped, slept, crashed].map(m => resumes(m.id))).toEqual([["delivered"], ["delivered"], ["delivered"]]);
  }, 60_000);

  test("저장 공간 오류만 가려낸다", () => {
    for (const text of ["ENOSPC: no space left on device, write", "write /x: No space left on device (os error 28)", "database or disk is full"]) expect(storageError(text)).toBe(true);
    for (const text of ["API Error: 529 Overloaded", "usage limit reached", "context window is full"]) expect(storageError(text)).toBe(false);
  });

  test("저장 공간 할 일이 나아져 닫힐 때만 부른다", () => {
    const db = openDb(":memory:"); cleanups.push(() => db.close());
    const store = new Store(db, new Bus()); store.createProject({ name: "가게", cwd: "/private/tmp/fake-shop" });
    let free = 50 * 1024 ** 3, called = 0;
    const watch = new SystemWatch({ store, home: "/fake", disk: () => ({ freeBytes: free, totalBytes: 500 * 1024 ** 3 }), engineFault: () => null, notify: () => {}, intervalMs: 0, onDiskRecovered: () => { called++; } });
    watch.tick(); free = DISK_CRITICAL_BYTES - 1; watch.tick(); expect(called).toBe(0);
    free = DISK_RECOVERED_BYTES + 1; watch.tick(); watch.tick(); expect(called).toBe(1);
  });
});

test("켜지 못한 까닭이 저장 공간이면 그렇게 적는다. 자리가 넉넉하면 원래 오류를 그대로 둔다", () => {
  const raw = (code: string) => Object.assign(new Error("disk I/O error"), { code }), wrapped = (code: string) => new Error("마이그레이션 전 백업을 만들지 못했습니다", { cause: raw(code) });
  for (const error of [raw("SQLITE_FULL"), wrapped("SQLITE_FULL"), wrapped("ENOSPC")]) expect(openFailure(error, "/x/iamceo.db", 10 ** 12)).toMatchObject({ code: "storage_full" });
  for (const error of [raw("SQLITE_IOERR_WRITE"), raw("SQLITE_CANTOPEN"), wrapped("SQLITE_IOERR")]) {
    expect(openFailure(error, "/x/iamceo.db", 3_000_000)).toMatchObject({ code: "storage_full" });
    expect(openFailure(error, "/x/iamceo.db", 10 ** 12)).toBe(error);
    expect(openFailure(error, "/x/iamceo.db", null)).toBe(error);
  }
  const other = new Error("미래 DB 스키마");
  expect(openFailure(other, "/x/iamceo.db", 0)).toBe(other);
});

describe("승인 카드 제목", () => {
  const folder = "/private/var/shop/아주-긴-폴더-이름을-가진-프로젝트/그-안의-또-긴-폴더/그리고-하나-더-들어간-폴더/온라인-가게";
  const title = (path: string, cwd: string | null = folder, input: Record<string, unknown> = { content: "abc" }) => titleTargets("Write", { file_path: path, ...input }, cwd, describeToolTargets("Write", { file_path: path, ...input })).ko;
  test("일하는 폴더 안의 파일은 그 폴더를 뺀다. 본문의 경로는 온전하다", () => {
    expect(title(`${folder}/소개.md`)).toBe("소개.md (3자)");
    expect(title(`${folder}/docs/소개.md`)).toBe("docs/소개.md (3자)");
    expect(describeToolTargets("Write", { file_path: `${folder}/소개.md`, content: "abc" }).ko).toContain(folder);
    expect(titleTargets("edit_file", { Path: `${folder}/a.ts` }, folder, describeToolTargets("edit_file", { Path: `${folder}/a.ts` })).en).toBe("a.ts");
  });
  test("밖의 긴 경로는 가운데를 줄이고 파일 이름을 남긴다", () => {
    const shown = title(`${folder}/소개.md`, "/private/var/other");
    expect(shown).toStartWith("/private/var/shop/"); expect(shown).toEndWith("…/소개.md (3자)"); expect(Array.from(shown).length).toBeLessThanOrEqual(70);
    const long = title(`${folder}/${"가".repeat(100)}.md`);
    expect(long).toEndWith(".md (3자)"); expect(Array.from(long).length).toBeLessThanOrEqual(70);
  });
  test("이름이 비슷한 다른 폴더, '..' 가 든 경로, 명령은 줄이지 않는다", () => {
    expect(title("/work/shop-old/a.md", "/work/shop")).toBe("/work/shop-old/a.md (3자)");
    expect(title("/work/shop/../secret.md", "/work/shop")).toBe("/work/shop/../secret.md (3자)");
    const command = describeToolTargets("Bash", { command: "rm -rf /work/shop/build" });
    expect(titleTargets("Bash", { command: "rm -rf /work/shop/build" }, "/work/shop", command)).toBe(command);
  });
});

test("폴더 고르기: 홈에서는 iCloud Drive 가 맨 위, Library 가 맨 끝이다. 다른 폴더의 차례는 그대로다", async () => {
  const f = await folderFixture(); cleanups.push(() => f.close());
  const names = async (path?: string) => ((await (await f.request(`/api/folders${path ? `?path=${encodeURIComponent(path)}` : ""}`)).json()).entries as { name: string; path: string }[]);
  for (const name of ["Library", "Work", "code"]) mkdirSync(join(f.home, name));
  expect((await names()).map(e => e.name)).toEqual(["code", "Work", "Library"]);
  const cloud = join(f.home, "Library", "Mobile Documents", "com~apple~CloudDocs"); mkdirSync(join(cloud, "가게"), { recursive: true });
  const home = await names();
  expect(home.map(e => e.name)).toEqual(["iCloud Drive", "code", "Work", "Library"]);
  expect((await names(home[0]!.path)).map(e => e.name)).toEqual(["가게"]);
  expect(home[0]!.path).toBe(realpathSync(cloud));
});

test("0.1.0 의 기본 방식으로 돌던 총괄은 서버를 켜면 같은 대화로 이어 열려 밀린 글을 받는다. herdr 로 연 것은 예전처럼 세워 둔다", async () => {
  const t = await coreSetup({ timings });
  cleanups.push(() => t.close());
  const lead = await t.orch.startConductor(t.project.id), session = t.member(lead.id).sessionId!;
  const first = await t.orch.sendUserMessage(t.project.id, { text: "첫 글", targetMemberId: lead.id });
  await t.waitFor("첫 글", () => t.store.getMessage(first.id)?.delivery === "delivered" && t.member(lead.id).status === "idle");
  for (let n = 0; ; n++) try { await t.orch.sleepMember(lead.id, { force: true }); break; } catch (e) { if (n > 50) throw e; await Bun.sleep(100); }
  t.store.patchMember(lead.id, { backend: "headless", paneId: null, status: "idle" });
  const old = t.store.createMember({ projectId: t.project.id, handle: "old", name: "옛 팀장", kind: "worker", origin: "runner", backend: "herdr", status: "idle", sessionId: "22222222-2222-4222-8222-222222222222", paneId: "old:p1" });
  const next = await t.restart({ timings });
  cleanups.push(() => next.close());
  const sent = await next.orch.sendUserMessage(t.project.id, { text: "이어서 해 줘", targetMemberId: lead.id });
  await next.waitFor("전달", () => next.store.getMessage(sent.id)?.delivery === "delivered", 15_000);
  expect(next.member(lead.id)).toMatchObject({ backend: "core", sessionId: session });
  expect(next.runs().filter(run => run.memberId === lead.id).at(-1)!.resumeFlag).toBe(session);
  expect(next.member(old.id)).toMatchObject({ backend: "herdr", lastErrorCode: "last_error_legacy_session" });
}, 60_000);
