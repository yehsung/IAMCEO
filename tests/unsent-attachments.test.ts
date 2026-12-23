// 0.4.0(S13 A-10): 보내지 않은 첨부 찾기. 가리키는 곳이 하나라도 있으면 고르지 않는다. 옮기는 일은 tests/work-folders.test.ts.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { createStorageReferences } from "../server/storage-maintenance.ts";
import { Store } from "../server/store.ts";
import { attachmentSent, UNSENT_QUIET_MS, unsentAttachments } from "../server/unsent-attachments.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "iamceo-unsent-")), uploadsDir = join(home, "uploads"), inboxDir = join(home, "inbox");
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  for (const dir of [uploadsDir, inboxDir]) mkdirSync(dir);
  const db = openDb(":memory:"); cleanups.push(() => db.close());
  const store = new Store(db, new Bus());
  const project = store.createProject({ name: "예시", cwd: "/tmp" }).id;
  const member = store.createMember({ projectId: project, handle: "w1", name: "팀장", kind: "worker" }).id;
  let n = 0;
  const attach = (name = "a.txt") => {
    const id = `a_test${String(++n).padStart(8, "0")}`, dir = join(uploadsDir, id);
    mkdirSync(dir); writeFileSync(join(dir, name), "12345");
    return store.createAttachment({ id, name, mime: "text/plain", size: 5, path: join(dir, name) });
  };
  const find = async (now = Date.now() + UNSENT_QUIET_MS + 60_000) => (await unsentAttachments(db, { uploadsDir, inboxDir, before: now - UNSENT_QUIET_MS })).map(item => item.id);
  return { home, uploadsDir, inboxDir, db, store, project, member, attach, find };
}

test("30일이 지났고 아무 데서도 가리키지 않는 것만 고른다", async () => {
  const f = fixture(), a = f.attach();
  expect(await f.find()).toEqual([a.id]);
  expect(await f.find(Date.now() + 29 * 86_400_000)).toEqual([]);
  expect(await unsentAttachments(f.db, { uploadsDir: f.uploadsDir, inboxDir: f.inboxDir, before: Date.now() + 1000 })).toEqual([{ id: a.id, dir: join(f.uploadsDir, a.id), bytes: 5 }]);
});

test("DB 의 어느 표 어느 글 칸이 가리켜도 고르지 않는다. 새 표·새 칸도 저절로 본다", async () => {
  const f = fixture(), { db } = f;
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'file_search_%' AND name != 'attachments'").all().map(row => row.name);
  let cells = 0;
  for (const table of tables) {
    const all = db.query<{ name: string; type: string; notnull: number; pk: number }, []>(`PRAGMA table_info(${table})`).all();
    for (const cell of all.filter(({ type }) => /TEXT|^$/.test(type))) {
      const a = f.attach();
      const columns = all.filter(({ name, notnull, pk, type }) => name === cell.name || (notnull || pk) && !(pk && type === "INTEGER" && all.filter(column => column.pk).length === 1));
      const value = table === "files" && cell.name === "html" ? `<img src="/api/attachments/${a.id}/a.txt">` : JSON.stringify([{ id: a.id }]);
      db.exec("SAVEPOINT cell");
      db.query(`INSERT INTO ${table} (${columns.map(({ name }) => `"${name}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
        .run(...columns.map(({ name, type }) => name === cell.name ? value : /INT|REAL|NUM/.test(type) ? 1_000_000 + cells : `줄-${cells}`));
      expect(await f.find(), `${table}.${cell.name}`).not.toContain(a.id);
      db.exec("ROLLBACK TO cell; RELEASE cell");
      expect(await f.find()).toContain(a.id);
      db.query("DELETE FROM attachments WHERE id = ?").run(a.id);
      cells++;
    }
  }
  expect(cells).toBeGreaterThan(200);
}, 60_000);

test("대화·자료·결재·할 일·전달 가운데 지금 쓰는 길로 넣은 것은 남고, 예전 판정(isReferenced)이 가리킨다고 한 것도 모두 남는다", async () => {
  const f = fixture(), { store, project } = f;
  const [message, file, decision, delivery, received, none] = Array.from({ length: 6 }, () => f.attach());
  store.createMessage({ projectId: project, mine: true, who: "대표", kind: "나", body: "", attachments: [message!] });
  store.createFile({ projectId: project, title: "자료", attachments: [file!] });
  store.createDecision({ projectId: project, who: "팀장", title: "결재", images: [decision!] });
  store.enqueue({ projectId: project, memberId: f.member, kind: "instruction", text: `첨부: ${delivery!.path}` });
  mkdirSync(join(f.inboxDir, f.member)); writeFileSync(join(f.inboxDir, f.member, `${received!.id}-a.txt`), "");
  expect(await f.find()).toEqual([none!.id]);
  expect([message, file, decision, none].map(item => attachmentSent(f.db, item!.id))).toEqual([true, true, true, false]);
  const references = createStorageReferences(store, f.inboxDir);
  const all = [message, file, decision, delivery, received, none].map(item => item!);
  f.db.exec("DELETE FROM attachments"); // 줄이 있으면 늘 '쓰는 중'이라 하므로 나머지 판정만 본다.
  expect(all.filter(item => !references.isReferenced(item)).map(item => item.id)).toEqual([none!.id]);
});

test("자리가 예상과 다르면 고르지 않는다: 링크, 다른 파일이 더 있음, 다른 경로, 받은 폴더가 링크", async () => {
  const f = fixture();
  const extra = f.attach(); writeFileSync(join(f.uploadsDir, extra.id, "b.txt"), "");
  const gone = f.attach(); rmSync(gone.path);
  const linked = f.attach(); rmSync(linked.path); symlinkSync("/etc/hosts", linked.path);
  const moved = f.attach(); f.db.query("UPDATE attachments SET path = '/tmp/elsewhere.txt' WHERE id = ?").run(moved.id);
  const fine = f.attach();
  expect(await f.find()).toEqual([fine.id]);
  symlinkSync(f.home, join(f.inboxDir, "m_linked"));
  expect(await f.find()).toEqual([]);
  expect(existsSync(fine.path)).toBe(true);
});
