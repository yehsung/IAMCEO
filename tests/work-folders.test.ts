// 0.3.5(디스크-1·4, AI 사용-6): 오래된 작업 폴더·서브에이전트 기록 정리. 묻기 전에는 옮기지 않고, 고른 것만 다시 확인해 휴지통으로 옮긴다.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { scanHere, scanInWorker } from "../server/folder-scan.ts";
import { Store } from "../server/store.ts";
import { DISK_LOW_BYTES, SystemWatch } from "../server/system-watch.ts";
import { WORK_HOME, WorkFolders, type WorkFoldersOptions } from "../server/work-folders.ts";
import { WorktreeGit } from "../server/worktrees.ts";
import { mustRender, type ServerTextRef } from "../shared/server-text.ts";
import { removeTree } from "./preload-tmp.ts";

const DAY = 86_400_000;
const SESSION = "11111111-2222-4333-8444-555555555555", STRANGER = "99999999-2222-4333-8444-555555555555";
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });

function fixture(options: Partial<WorkFoldersOptions> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-work-folders-")));
  closers.push(() => removeTree(root));
  const cwd = join(root, "project"), user = join(root, "user"), home = join(user, ".iamceo"), bin = join(root, "trash");
  const records = join(user, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  for (const dir of [cwd, home, bin, join(records, SESSION, "subagents")]) mkdirSync(dir, { recursive: true });
  const db = openDb(":memory:"); closers.push(() => db.close());
  const store = new Store(db, new Bus());
  const project = store.createProject({ name: "예시", cwd });
  const member = store.createMember({ projectId: project.id, handle: "w1", role: "", name: "팀장", kind: "worker", cli: "claude" });
  store.patchMember(member.id, { sessionId: SESSION });
  // 파일의 변경 시각은 되돌릴 수 없으니 시계를 앞으로 보낸다: 지금 만든 것이 20일 지난 것이 된다.
  const clock = { now: Date.now() + 20 * DAY };
  const trashed: string[] = [], said: string[] = [];
  const make = (): WorkFolders => {
    const work = new WorkFolders({ store, home, userHome: user, git: new WorktreeGit(), writable: () => true, now: () => clock.now, scan: async request => scanHere(request),
      say: (_: string, ref: ServerTextRef) => { said.push(mustRender(ref, "ko")); }, inUse: async () => new Set(),
      trash: async path => { trashed.push(path); renameSync(path, join(bin, `${trashed.length}-${basename(path)}`)); return true; }, ...options });
    closers.push(() => work.stop());
    return work;
  };
  /** 디스크를 실제로 쓰지 않고 큰 폴더로 보이게 하는 대신, 재는 함수의 답에 크기를 더한다. */
  const big = new Map<string, number>();
  const measured = options.scan;
  options.scan = measured ?? (async request => {
    const result = scanHere(request);
    return { ...result, folders: result.folders.map(item => ({ ...item, bytes: item.bytes + (big.get(basename(item.path)) ?? 0) })), records: result.records.map(item => ({ ...item, bytes: item.bytes + (big.get(basename(item.path)) ?? 0) })) };
  });
  const folder = (name: string, size = 600e6, at = join(cwd, ".iamceo", "work")) => {
    const path = join(at, name);
    mkdirSync(join(path, "out"), { recursive: true });
    writeFileSync(join(path, "out", "a.bin"), "x");
    big.set(name, size);
    return path;
  };
  const record = (path: string, size = 700e6, session = SESSION) => {
    const file = join(records, session, "subagents", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{}\n");
    big.set(basename(file), size);
    return file;
  };
  // 카드와 할 일은 본사(첫 프로젝트)에 연다.
  const hq = store.listProjects()[0]!;
  const cards = () => store.listDecisions(hq.id);
  const card = () => cards().find(item => item.status === "open");
  return { hq, cards, root, cwd, home, user, records, bin, store, project, clock, trashed, said, folder, record, card, make };
}

function git(dir: string, ...args: string[]): void {
  const done = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
}
/** 원격에 올린 커밋 하나가 있는 저장소. */
function repo(dir: string, remote: string): void {
  Bun.spawnSync(["git", "init", "-q", "--bare", remote]);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a");
  git(dir, "add", "."); git(dir, "commit", "-qm", "a");
  git(dir, "remote", "add", "origin", remote); git(dir, "push", "-q", "origin", "main"); git(dir, "fetch", "-q");
}

describe("작업 폴더 정리", () => {
  test("지침: 역할 넷이 모두 같은 자리·지울 목록·시뮬레이터 뒷정리를 받는다", () => {
    const roles = join(import.meta.dir, "..", "server", "roles");
    const part = readFileSync(join(roles, "parts", "mac-shared.md"), "utf8");
    expect(part).toContain(`\`${WORK_HOME}/`);
    expect(part).toContain("지워도 되는 폴더");
    expect(part).toContain("xcrun simctl delete");
    for (const role of ["root", "conductor", "worker", "pm"]) expect(readFileSync(join(roles, `${role}.md`), "utf8")).toContain("{{> mac-shared}}");
  });

  test("오래된 폴더를 카드 한 장에 목록으로 묻고, 고른 뒤에만 휴지통으로 옮긴다", async () => {
    const f = fixture(), work = f.make();
    const one = f.folder("20261201-build"), old = f.folder("legacy-build", 600e6, f.records);
    await work.tick();
    const card = f.card()!;
    expect(card).toMatchObject({ who: "시스템", rec: null, status: "open" });
    expect(card.title).toContain("1.2GB");
    expect(card.detail).toContain("예시 / 20261201-build");
    expect(card.detail).toContain("예시 / legacy-build");
    expect(card.options.map(option => option.k)).toEqual(["folders", "keep"]);
    expect(f.trashed).toEqual([]);
    // 카드가 열려 있는 동안 다시 묻지 않는다(서버를 다시 켜도).
    f.clock.now += 2 * DAY;
    await f.make().tick();
    expect(f.cards()).toHaveLength(1);
    expect(work.owns(card.id)).toBe(true);
    expect(work.answer(card.id, { choice: "folders" })).toMatchObject({ status: "delivered", choice: "folders" });
    await work.tick();
    expect(f.trashed.sort()).toEqual([one, old].sort());
    expect([existsSync(one), existsSync(old), existsSync(join(f.records, SESSION))]).toEqual([false, false, true]);
    expect(f.said).toHaveLength(1);
    expect(f.said[0]).toContain("작업 폴더 2개");
    expect(work.owns(card.id)).toBe(false);
  });

  test("인계 파일(RESUME·HANDOFF)이 바로 안에 있는 폴더는 카드 줄에 표시한다", async () => {
    const f = fixture(), work = f.make();
    writeFileSync(join(f.folder("handed", 600e6), "HANDOFF.md"), "다음 할 일");
    writeFileSync(join(f.folder("plain", 600e6), "handoffs.txt"), "이름만 비슷한 파일");
    await work.tick();
    const line = (name: string) => f.card()!.detail.split("\n").find(l => l.includes(`예시 / ${name}`))!;
    expect(line("handed")).toEndWith(" · 인계 파일 있음");
    expect(line("plain")).not.toContain("인계");
  });

  test("팀 기억이 가리키는 폴더는 카드 줄에 표시한다: 절대·~·.iamceo/work 경로와 알아볼 만한 이름만", async () => {
    const f = fixture(), work = f.make();
    const memory = join(f.records, "memory"), tree = join(f.cwd, ".worktrees", "w1");
    f.store.patchMember(f.store.listMembers(f.project.id)[0]!.id, { cwd: tree });
    const treeMemory = join(dirname(f.records), tree.replace(/[^a-zA-Z0-9]/g, "-"), "memory");
    for (const dir of [memory, treeMemory]) mkdirSync(dir, { recursive: true });
    const names = ["abs-path", "home-path", "rel", "20261201-build", "build", "far-12345", "20261201-build2", "linked-77777", "huge-777777", "from-worktree-1", "handed-1234"];
    const at = Object.fromEntries(names.map(name => [name, f.folder(name, 200e6, name === "home-path" ? f.records : undefined)]));
    writeFileSync(join(at["handed-1234"]!, "RESUME.md"), "");
    writeFileSync(join(memory, "MEMORY.md"), `이어서 할 것은 ${at["abs-path"]}/out 에. 비밀스러운 까닭\n(~/.claude/projects/${basename(f.records)}/home-path)\n.iamceo/work/rel에 있음. build 는 흔한 낱말, x-20261201-build2 와 20261201-build2.zip 은 다른 이름. handed-1234`);
    writeFileSync(join(memory, "topic.md"), "검증본: 20261201-build.");
    writeFileSync(join(memory, "notes.txt"), "far-12345"); // .md 가 아니다
    writeFileSync(join(memory, "huge.md"), `${"가".repeat(400_000)} huge-777777`); // 앞 1MB 만 읽는다
    writeFileSync(join(f.root, "outside.md"), "linked-77777"); symlinkSync(join(f.root, "outside.md"), join(memory, "link.md"));
    mkdirSync(join(memory, "dir.md"));
    writeFileSync(join(treeMemory, "MEMORY.md"), "from-worktree-1");
    await work.tick();
    const detail = f.card()!.detail, marked = [...detail.matchAll(/^- 예시 \/ (\S+) .* · 팀 기억에서 가리킴$/gm)].map(match => match[1]!).sort();
    expect(marked).toEqual(["20261201-build", "abs-path", "from-worktree-1", "home-path", "rel"]);
    expect(detail.split("\n").find(line => line.includes("handed-1234"))).toEndWith(" · 인계 파일 있음");
    expect(detail).not.toContain("비밀스러운");
  });

  test("보내지 않은 첨부는 카드가 열릴 때만 한 줄로 싣고, '모두 휴지통으로'를 고를 때만 옮긴다", async () => {
    const f = fixture(); f.clock.now = Date.now() + 40 * DAY;
    const attach = (id: string) => {
      const dir = join(f.home, "uploads", id);
      mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "그림.png"), "x".repeat(2_000_000));
      return f.store.createAttachment({ id, name: "그림.png", mime: "image/png", size: 2_000_000, path: join(dir, "그림.png") });
    };
    const lonely = attach("a_lonely00001"), later = attach("a_later000001"), young = attach("a_young000001");
    f.store.db.query("UPDATE attachments SET created_at = ? WHERE id = ?").run(new Date(f.clock.now - 29 * DAY).toISOString(), young.id);
    const work = f.make();
    // 첨부만으로는 카드를 만들지 않는다.
    await work.tick();
    expect(f.card()).toBeUndefined();
    const folder = f.folder("build", 2e9);
    f.clock.now += DAY / 2; f.store.saveApiRecovery("work_folders", {}); f.store.db.query("UPDATE attachments SET created_at = ? WHERE id = ?").run(new Date(f.clock.now - 29 * DAY).toISOString(), young.id);
    await work.tick();
    const card = f.card()!;
    expect(card.options.map(option => option.k)).toEqual(["all", "folders", "keep"]);
    expect(card.detail).toContain("보내지 않은 첨부 2개, 약 4MB");
    expect(JSON.stringify(f.store.loadApiRecovery("work_folders"))).not.toContain(lonely.id);
    // 카드가 뜬 뒤 보낸 것은 남는다.
    f.store.createMessage({ projectId: f.project.id, mine: true, who: "대표", kind: "나", body: "이제 보냄", attachments: [later] });
    work.answer(card.id, { choice: "all" });
    await work.tick();
    expect(f.trashed).toEqual([folder, dirname(lonely.path)]);
    expect([lonely, later, young].map(item => [existsSync(item.path), !!f.store.getAttachment(item.id)])).toEqual([[false, false], [true, true], [true, true]]);
    expect(f.said).toEqual(["휴지통으로 옮겼습니다: 작업 폴더 1개, 서브에이전트 기록 0개, 보내지 않은 첨부 1개(약 2.0GB). 휴지통을 비우면 저장 공간이 늘어납니다"]);
  });

  test("폴더만 고르면 첨부는 두고 한 달 동안 싣지 않는다. 휴지통에 넣지 못하면 첨부 줄도 남긴다", async () => {
    const f = fixture({ trash: async path => { if (path.includes("uploads")) return false; renameSync(path, join(f.bin, basename(path))); return true; } });
    f.clock.now = Date.now() + 40 * DAY;
    const dir = join(f.home, "uploads", "a_lonely00001");
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "a.txt"), "x");
    f.store.createAttachment({ id: "a_lonely00001", name: "a.txt", mime: "text/plain", size: 1, path: join(dir, "a.txt") });
    const work = f.make(), next = async (name: string, days: number) => { f.folder(name, 2e9); f.clock.now += days * DAY; await work.tick(); return f.card()!; };
    let card = await next("one", 0);
    work.answer(card.id, { choice: "folders" }); await work.tick();
    expect(f.said[0]).toBe("휴지통으로 옮겼습니다: 작업 폴더 1개, 서브에이전트 기록 0개(약 2.0GB). 휴지통을 비우면 저장 공간이 늘어납니다");
    card = await next("two", 2);
    expect(card.detail).not.toContain("보내지 않은 첨부");
    work.answer(card.id, { choice: "folders" }); await work.tick();
    card = await next("three", 30);
    expect(card.detail).toContain("보내지 않은 첨부 1개");
    work.answer(card.id, { choice: "all" }); await work.tick();
    expect([existsSync(dir), !!f.store.getAttachment("a_lonely00001")]).toEqual([true, true]);
    expect(f.said[2]).toContain("1개는 남겨 두었습니다");
  });

  test("안 보낸 첨부를 휴지통으로 옮기는 동안에는 그 첨부로 보낼 수 없다: 파일 없는 첨부 줄이 남지 않는다", async () => {
    let during: { row: boolean } | undefined;
    const f = fixture({ trash: async path => {
      if (path.includes("uploads")) during = { row: !!f.store.getAttachment("a_lonely00001") };
      renameSync(path, join(f.bin, basename(path))); return true;
    } });
    f.clock.now = Date.now() + 40 * DAY;
    const dir = join(f.home, "uploads", "a_lonely00001");
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "a.txt"), "x");
    f.store.createAttachment({ id: "a_lonely00001", name: "a.txt", mime: "text/plain", size: 1, path: join(dir, "a.txt") });
    const work = f.make(); f.folder("one", 2e9); await work.tick();
    work.answer(f.card()!.id, { choice: "all" }); await work.tick();
    // 파일이 옮겨지는 때에는 줄이 이미 없다. 이때 서버가 꺼져도 다음 백업이 없는 파일을 찾지 않는다.
    expect(during).toEqual({ row: false });
    expect([existsSync(dir), !!f.store.getAttachment("a_lonely00001")]).toEqual([false, false]);
  });

  test("14일 안에 바뀐 것, 앱 보관본, 커밋·푸시하지 않은 작업, 쓰는 중인 것, 확인하지 못한 것은 올리지 않는다", async () => {
    const busy = new Set<string>();
    const f = fixture({ inUse: async () => busy });
    const ok = f.folder("quiet", 2e9);
    mkdirSync(join(f.folder("shipped"), "App.xcarchive"));
    writeFileSync(join(f.folder("symbols"), "App.dSYM.zip"), "x");
    writeFileSync(join(f.folder("package"), "App.ipa"), "x");
    busy.add(f.folder("used"));
    const remote = (name: string) => join(f.root, `${name}.git`);
    repo(f.folder("pushed"), remote("pushed"));
    const dirty = f.folder("dirty"); repo(dirty, remote("dirty")); writeFileSync(join(dirty, "b.txt"), "b");
    const ahead = f.folder("ahead"); repo(ahead, remote("ahead")); appendFileSync(join(ahead, "a.txt"), "b"); git(ahead, "commit", "-qam", "b");
    const side = f.folder("side"); repo(side, remote("side")); git(side, "checkout", "-q", "-b", "topic"); git(side, "commit", "-q", "--allow-empty", "-m", "b"); git(side, "checkout", "-q", "main");
    const stash = f.folder("stash"); repo(stash, remote("stash")); appendFileSync(join(stash, "a.txt"), "b"); git(stash, "stash", "-q");
    // 작업본: 깨끗하고 푸시했으면 올리고, 잠겼으면 올리지 않는다.
    const main = join(f.root, "main"); repo(main, remote("main"));
    git(main, "worktree", "add", "-q", "--detach", f.folder("tree") + "/w"); git(main, "worktree", "add", "-q", "--detach", f.folder("locked") + "/w"); git(main, "worktree", "lock", join(f.cwd, ".iamceo/work/locked/w"));
    Bun.spawnSync(["git", "init", "-q", "--bare", join(f.folder("bare"), "x")]);
    mkdirSync(join(f.folder("broken"), "x"), { recursive: true }); writeFileSync(join(f.cwd, ".iamceo/work/broken/x/.git"), "gitdir: /nowhere\n");
    const work = f.make();
    await work.tick();
    const listed = [...f.card()!.detail.matchAll(/^- 예시 \/ (\S+)/gm)].map(match => match[1]!).sort();
    // git init 이 채운 out/a.bin 은 커밋됐다. 깨끗하고 모두 올라간 것만 남는다.
    expect(listed).toEqual(["pushed", "quiet", "tree"]);
    // 열흘 된 것은 아직이다.
    const young = fixture(); young.folder("quiet", 2e9); young.clock.now = Date.now() + 13 * DAY;
    await young.make().tick();
    expect(young.card()).toBeUndefined();
    expect(existsSync(ok)).toBe(true);
  }, 30_000);

  test("고른 뒤 옮기기 직전에 바뀐 폴더와 링크로 바뀐 자리는 남긴다", async () => {
    const f = fixture(), work = f.make();
    const keep = f.folder("keep"), go = f.folder("go");
    await work.tick();
    f.clock.now = Date.now() + 14 * DAY - 60_000; // 방금 바꾼 것은 14일이 안 됐고
    const scanned = f.card()!;
    // 두 폴더 다 14일이 안 된 것으로 보이면 아무것도 옮기지 않는다.
    work.answer(scanned.id, { choice: "folders" });
    await work.tick();
    expect([existsSync(keep), existsSync(go), f.trashed.length]).toEqual([true, true, 0]);
    expect(f.said[0]).toContain("휴지통으로 옮긴 것이 없습니다");
    // 정한 자리가 링크면 따라가지 않는다.
    const g = fixture(), outside = join(g.root, "outside");
    mkdirSync(join(outside, "work", "precious"), { recursive: true });
    symlinkSync(outside, join(g.cwd, ".iamceo"));
    await g.make().tick();
    expect(g.card()).toBeUndefined();
  });

  test("앞 폴더를 옮기는 동안 바뀌거나 열린 폴더는 남긴다: 폴더마다 옮기기 바로 앞에서 다시 본다", async () => {
    const seen: string[] = [], busy = new Set<string>();
    const f = fixture({ inUse: async () => busy, trash: async path => {
      seen.push(path); renameSync(path, join(f.bin, basename(path)));
      if (seen.length === 1) { writeFileSync(join(written, "NEW-WORK"), "x"); busy.add(opened); }
      return true;
    } });
    const first = f.folder("first", 900e6), written = f.folder("written", 800e6), opened = f.folder("opened", 700e6), last = f.folder("last", 600e6);
    f.clock.now = Date.now() + 20 * DAY;
    const work = f.make();
    await work.tick();
    // 새로 쓴 파일도 시계로는 14일이 넘었다. 카드에 적은 때보다 뒤에 바뀐 것만으로 남겨야 한다.
    await Bun.sleep(5);
    work.answer(f.card()!.id, { choice: "folders" });
    await work.tick();
    expect(seen).toEqual([first, last]);
    expect([existsSync(join(written, "NEW-WORK")), existsSync(opened)]).toEqual([true, true]);
    expect(f.said[0]).toContain("작업 폴더 2개");
    expect(f.said[0]).toContain("2개는 남겨 두었습니다");
  });

  test("기록을 휴지통에 넣지 못하면 옮겼다고 하지 않고 어디 있는지 알리고, 하루 뒤 다시 넣는다", async () => {
    let works = false, tried = 0;
    const f = fixture({ trash: async path => { tried++; if (!works && path.includes("record-cleanup")) return false; renameSync(path, join(f.bin, basename(path))); return true; } });
    f.clock.now = Date.now() + 40 * DAY;
    f.record("agent-a1.jsonl", 2e9); f.folder("build");
    const work = f.make(), staging = join(f.home, "record-cleanup");
    await work.tick();
    work.answer(f.card()!.id, { choice: "all" });
    await work.tick();
    expect(f.said).toHaveLength(2);
    expect(f.said[0]).toContain("휴지통에 넣지 못했습니다");
    expect(f.said[0]).toContain(staging);
    expect(f.said[1]).toContain("작업 폴더 1개, 서브에이전트 기록 0개(약 600MB)");
    expect(readdirSync(staging)).toHaveLength(1);
    // 같은 날에는 다시 하지 않는다. 다음 날 서버를 다시 켜도 이어서 넣고 한 번만 알린다.
    const before = tried; await work.tick(); expect(tried).toBe(before);
    f.clock.now += DAY; await f.make().tick();
    expect([tried, f.said.length]).toEqual([before + 1, 2]);
    works = true; f.clock.now += DAY; await f.make().tick();
    expect(existsSync(staging)).toBe(false);
    expect(f.said).toHaveLength(3);
    expect(f.said[2]).toContain("서브에이전트 기록 1개(약 2.0GB)를 휴지통에 넣었습니다");
    f.clock.now += DAY; await f.make().tick();
    expect(f.said).toHaveLength(3);
  });

  test("서브에이전트 기록은 따로 고른다: 우리 세션의 아는 이름만, 30일 넘은 것만, 자리 모양 그대로 모아 한 번에", async () => {
    const f = fixture(); f.clock.now = Date.now() + 40 * DAY;
    const agent = f.record("agent-a1.jsonl"), meta = f.record("agent-a1.meta.json", 0);
    const run = [f.record("workflows/wf_1/agent-b.jsonl"), f.record("workflows/wf_1/journal.jsonl", 0)];
    const odd = f.record("notes.txt"), mixed = f.record("workflows/wf_2/agent-c.jsonl"), extra = f.record("workflows/wf_2/todo.md");
    const stranger = f.record("agent-z.jsonl", 9e9, STRANGER);
    const transcript = join(f.records, `${SESSION}.jsonl`); writeFileSync(transcript, "{}\n");
    const folder = f.folder("20261201-build", 2e9);
    const work = f.make();
    await work.tick();
    const card = f.card()!;
    expect(card.options.map(option => option.k)).toEqual(["all", "folders", "records", "keep"]);
    expect(card.detail).toContain("서브에이전트 기록 4개, 약 1.4GB");
    expect(existsSync(agent)).toBe(true);
    work.answer(card.id, { choice: "records" });
    await work.tick();
    expect([agent, meta, ...run].map(path => existsSync(path))).toEqual([false, false, false, false]);
    expect([odd, mixed, extra, stranger, transcript, folder].map(path => existsSync(path))).toEqual([true, true, true, true, true, true]);
    expect(f.trashed).toHaveLength(1);
    const moved = join(f.bin, readdirSync(f.bin)[0]!, basename(f.records), SESSION, "subagents");
    expect(existsSync(join(moved, "agent-a1.jsonl")) && existsSync(join(moved, "workflows", "wf_1", "journal.jsonl"))).toBe(true);
    // 고르지 않은 폴더는 한 달 동안 다시 묻지 않고, 그 뒤에는 다시 묻는다.
    f.clock.now += 2 * DAY; await work.tick();
    expect(f.card()).toBeUndefined();
    f.clock.now += 30 * DAY; await work.tick();
    expect(f.card()!.options.map(option => option.k)).toEqual(["folders", "keep"]);
  });

  test("그대로 두기는 아무것도 옮기지 않고, 메모가 있는 답은 서버가 맡지 않는다", async () => {
    const f = fixture(), work = f.make(), path = f.folder("a", 2e9);
    await work.tick();
    const card = f.card()!;
    expect(work.answer(card.id, { choice: "folders", note: "이것만 빼고" })).toBeNull();
    expect(work.answer("d_other", { choice: "folders" })).toBeNull();
    expect(f.store.requireDecision(card.id).status).toBe("open");
    expect(work.answer(card.id, { choice: "keep" })).toMatchObject({ status: "delivered" });
    await work.tick(); f.clock.now += 2 * DAY; await work.tick();
    expect([existsSync(path), f.trashed.length, f.said.length, f.card()]).toEqual([true, 0, 0, undefined]);
  });

  test("옮기기 전에 서버가 꺼져도 다시 켜면 이어서 한 번만 끝낸다", async () => {
    const f = fixture(), first = f.make(), path = f.folder("a", 2e9);
    await first.tick();
    first.stop();
    first.answer(f.card()!.id, { choice: "folders" });
    expect(existsSync(path)).toBe(true);
    const second = f.make();
    await second.tick(); await second.tick();
    expect([existsSync(path), f.trashed.length, f.said.length]).toEqual([false, 1, 1]);
  });

  test("라이브 홈의 서버가 아니면 재지도 묻지도 않고, 하루에 한 번만 재고, 다음 날 큰 자리를 다시 적는다", async () => {
    let scans = 0;
    const count = async (request: Parameters<typeof scanHere>[0]) => { scans++; return scanHere(request); };
    const copy = fixture({ writable: () => false, scan: count }); copy.folder("a", 2e9);
    await copy.make().tick();
    expect(scans).toBe(0);
    const f = fixture({ scan: count }), work = f.make();
    await work.tick(); await work.tick(); await f.make().tick();
    expect(scans).toBe(1);
    f.clock.now += DAY; await work.tick();
    expect(scans).toBe(2);
  });

  test("저장 공간이 줄면 할 일에 큰 자리 다섯을 이름과 크기로 적는다", async () => {
    const f = fixture(), work = f.make();
    expect(work.biggest()).toBeNull();
    for (const [index, name] of ["a", "b", "c", "d", "e", "g"].entries()) f.folder(name, (index + 1) * 1e9);
    await work.tick();
    const watch = new SystemWatch({ store: f.store, home: f.home, disk: () => ({ freeBytes: DISK_LOW_BYTES - 1, totalBytes: 1e12 }), engineFault: () => null, notify: () => {}, intervalMs: 0,
      diskDetailExtra: () => [work.biggest()].filter(line => line !== null) });
    watch.tick();
    const detail = f.store.listTodos(f.hq.id)[0]!.detail!;
    expect(detail.split("\n").at(-1)).toMatch(/^용량을 많이 차지하는 폴더\(.+ 기준\): 예시 \/ g 6\.0GB · 예시 \/ e 5\.0GB · 예시 \/ d 4\.0GB · 예시 \/ c 3\.0GB · 예시 \/ b 2\.0GB$/);
  });

  test("작업 스레드에서 잰 값이 바로 잰 값과 같다. 백업은 첨부와 복제한 DB 를 세지 않는다", async () => {
    const f = fixture(); const folder = f.folder("a"); const file = f.record("agent-a1.jsonl");
    const backups = join(f.home, "backups");
    for (const [dir, mark] of [["full", null], ["cloned", ".cloned-database"], ["attachments", null]] as const) {
      mkdirSync(join(backups, dir), { recursive: true }); writeFileSync(join(backups, dir, "iamceo.db"), "x".repeat(8192)); if (mark) writeFileSync(join(backups, dir, mark), "");
    }
    const request = { folders: [folder], places: [{ id: "backups", path: backups, skip: ["attachments"], skipWith: ".cloned-database" }], records: { sessions: [join(f.records, SESSION)], before: Date.now() + DAY }, uid: process.getuid!(), every: 2, pauseMs: 1 };
    const here = scanHere(request);
    expect(await scanInWorker(request)).toEqual(here);
    expect(here.places[0]!.bytes).toBe(8192);
    expect(here.records.map(item => item.path)).toEqual([file]);
    // 읽지 못하는 요청은 멈추지 않고 실패한다.
    await expect(scanInWorker({ ...request, folders: null as unknown as string[] })).rejects.toThrow();
  });

  test("열려 있는지: 그 폴더 안의 파일을 연 프로세스가 있으면 쓰는 중이다(이 Mac 의 lsof)", async () => {
    const f = fixture({ inUse: undefined }), used = f.folder("used", 2e9), free = f.folder("used-not", 2e9);
    const child = Bun.spawn(["/bin/sleep", "60"], { cwd: join(used, "out") });
    try {
      await f.make().tick();
      const detail = f.card()!.detail;
      expect(detail).toContain(`/ ${basename(free)} ·`);
      expect(detail).not.toContain(`/ ${basename(used)} ·`);
    } finally { child.kill(); }
  }, 30_000);
});
