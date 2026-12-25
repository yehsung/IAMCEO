/** 0.3.2 점검(12-22)에서 재현한 데이터 안전 문제: 첨부 원본, 되돌리기, 로그, 복원 경로, 가득 찬 디스크 알림. */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup } from "../server/backup.ts";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { OwnerFlows } from "../server/flows/owner.ts";
import { acquireHomeOwner } from "../server/home-owner.ts";
import { restoreDatabase } from "../server/lifecycle/runtime.ts";
import { BoundedLogWriter } from "../server/log-writer.ts";
import { restoreBackup } from "../server/restore.ts";
import { Store } from "../server/store.ts";
import { DISK_CRITICAL_BYTES, SystemWatch } from "../server/system-watch.ts";
import type { Attachment, Member } from "../shared/types.ts";

const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "iamceo-audit-")));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const at = "2026-11-07T00:00:00.000Z";
function home(name: string) {
  const h = join(root, name);
  fs.mkdirSync(join(h, "uploads"), { recursive: true, mode: 0o700 }); fs.chmodSync(h, 0o700);
  fs.writeFileSync(join(h, "config.json"), JSON.stringify({ accessCode: "fixture", port: 0, hosts: ["127.0.0.1"] }), { mode: 0o600 });
  const db = openDb(join(h, "iamceo.db"));
  db.query("INSERT INTO projects (id,name,cwd,runner_enabled,created_at,updated_at) VALUES ('p','x','/tmp',0,?,?)").run(at, at);
  const path = join(h, "uploads", "a.txt");
  fs.writeFileSync(path, "orig", { mode: 0o600 });
  db.query("INSERT INTO attachments (id,name,mime,size,path,created_at) VALUES ('a','a.txt','text/plain',4,?,?)").run(path, at);
  return { h, db, path };
}

describe("0.3.2 점검: 데이터 안전", () => {
  test("팀장이 받은 첨부를 제자리에서 고쳐도 대표의 원본은 그대로다. 예전에 링크로 준 것은 다시 전달할 때 떼어 낸다", () => {
    const f = home("attach");
    const files = OwnerFlows.prototype.attachmentsFor.bind({ port: { home: f.h } } as unknown as OwnerFlows);
    const attachment = { id: "a", name: "a.txt", path: f.path, mime: "text/plain", size: 4 } as Attachment;
    const given = files({ id: "m1" } as Member, [attachment])[0]!.path;
    fs.writeFileSync(given, "고침");
    expect(fs.readFileSync(f.path, "utf8")).toBe("orig");
    // 고친 파일은 다음 전달이 덮지 않는다.
    expect(fs.readFileSync(files({ id: "m1" } as Member, [attachment])[0]!.path, "utf8")).toBe("고침");
    const linked = join(f.h, "inbox", "m2", "a-a.txt");
    fs.mkdirSync(join(f.h, "inbox", "m2"), { recursive: true });
    fs.linkSync(f.path, linked);
    expect(files({ id: "m2" } as Member, [attachment])[0]!.path).toBe(linked);
    expect(fs.statSync(linked).ino).not.toBe(fs.statSync(f.path).ino);
    expect(fs.readFileSync(linked, "utf8")).toBe("orig");
    f.db.close();
  });

  test("올린 뒤 크기가 바뀐 첨부가 있어도 백업을 뜨고, 그 백업은 복원된다. 결재 답의 첨부 경로도 새 자리를 가리킨다", () => {
    const f = home("backup");
    fs.writeFileSync(f.path, "올린 뒤 바뀐 내용");
    const att = JSON.stringify([{ id: "a", name: "a.txt", path: f.path }]);
    f.db.query("INSERT INTO decisions (id,project_id,title,who,status,images,answer_attachments,created_at) VALUES ('d','p','q','w','answered',?,?,?)").run(att, att, at);
    const snap = createBackup({ home: f.h, backupDir: join(root, "backup-out"), now: new Date(at) });
    const dest = join(root, "restored");
    restoreBackup({ snapshotDir: snap.directory, destinationHome: dest });
    const db = new Database(join(dest, "iamceo.db"), { readonly: true });
    const row = db.query<{ images: string; answer_attachments: string }, []>("SELECT images, answer_attachments FROM decisions").get()!;
    const path = JSON.parse(row.answer_attachments)[0].path as string;
    expect(path).toBe(JSON.parse(row.images)[0].path);
    expect(fs.readFileSync(path, "utf8")).toBe("올린 뒤 바뀐 내용");
    db.close(); f.db.close();
  });

  test("DB 되돌리기는 사본을 다 적은 뒤에야 지금 DB 를 뺀다: 복사가 실패하면 지금 DB 가 그대로 남는다", () => {
    const f = home("restore-db"); f.db.close();
    const live = join(f.h, "iamceo.db"), before = fs.readFileSync(live);
    const owner = acquireHomeOwner(f.h);
    try {
      expect(() => restoreDatabase(owner, fs.mkdtempSync(join(root, "folder-")), join(root, "aside"))).toThrow();
      expect(fs.readFileSync(live).equals(before)).toBe(true);
      expect(fs.readdirSync(f.h).filter(name => name.includes("restore-"))).toEqual([]);
      const snap = join(root, "snap.db"); fs.copyFileSync(live, snap);
      restoreDatabase(owner, snap, join(root, "aside2"));
      expect(fs.existsSync(live) && fs.existsSync(join(root, "aside2", "iamceo.db"))).toBe(true);
      // 바꾸는 동안 DB 가 없는 순간이 없다: 그때 꺼지면 옛 판이 빈 DB 로 뜬다.
      const real = fs.renameSync, missing: string[] = [];
      const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => { real(from, to); if (!fs.existsSync(live)) missing.push(String(from)); });
      try { restoreDatabase(owner, snap, join(root, "aside3")); } finally { spy.mockRestore(); }
      expect(missing).toEqual([]);
      expect(fs.existsSync(join(root, "aside3", "iamceo.db"))).toBe(true);
    } finally { owner.release(); }
  });

  test("로그 쓰기가 한 번 실패해도 잠시 뒤 다시 쓰고, 버린 만큼을 한 줄로 남긴다", () => {
    const path = join(root, "server.log");
    let now = Date.parse(at);
    const writer = new BoundedLogWriter(path, { retryMs: 30_000, now: () => now });
    writer.write(Buffer.from("앞\n")); writer.flush();
    const inner = writer as unknown as { fd: number };
    const real = inner.fd; inner.fd = fs.openSync(path, "r"); // 쓰기가 실패하게
    writer.write(Buffer.from("잃음\n")); writer.flush(); fs.closeSync(real);
    expect(writer.failed).toBe(true);
    expect(writer.write(Buffer.from("아직\n"))).toBe(false);
    now += 30_000;
    expect(writer.write(Buffer.from("뒤\n"))).toBe(true);
    writer.close();
    expect(writer.failed).toBe(false);
    const text = fs.readFileSync(path, "utf8");
    expect(text).toMatch(/^앞\n\n.*바이트를 버렸습니다\. 다시 씁니다\n뒤\n$/);
  });

  test("디스크가 가득 차 할 일을 적지 못해도 Mac 알림은 한 번 낸다", () => {
    const f = home("watch"), store = new Store(f.db, new Bus());
    const alerts: string[] = [];
    let full = true;
    const create = store.createTodo.bind(store);
    store.createTodo = ((input: Parameters<typeof create>[0]) => { if (full) throw new Error("database or disk is full"); return create(input); }) as typeof store.createTodo;
    const watch = new SystemWatch({ store, home: f.h, disk: () => ({ freeBytes: DISK_CRITICAL_BYTES - 1, totalBytes: 1 }), engineFault: () => null, notify: (title: string) => { alerts.push(title); } } as unknown as ConstructorParameters<typeof SystemWatch>[0]);
    watch.tick(); watch.tick();
    expect(alerts).toHaveLength(1);
    full = false;
    watch.tick();
    expect(f.db.query("SELECT 1 FROM todos").all()).toHaveLength(1);
    f.db.close();
  });
});
