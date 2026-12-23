// 0.3.5 자료 그림을 DB 밖 파일로(server/artifact-pictures.ts): 옮기기·되돌리기의 바이트 일치, 읽는 길 모두, 빠진 그림의 오류, 백업·복원, 정리, 명령줄.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactPicturesBusyError, movePictures, needsOlderDatabase, PICTURE_MIN_CHARS, PICTURE_SCHEMA_FENCE, picturesMovedSince, plainSchemaVersion, putPicturesBack, splitPictures } from "../server/artifact-pictures.ts";
import { BackupManager, createBackup, verifyBackup } from "../server/backup.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { MIGRATIONS, openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import { exportProjectZip, removeDeletedProjectFiles } from "../server/lifecycle/project-data.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { restoreBackup, verifyRestoredHome } from "../server/restore.ts";
import { ApiError, Store } from "../server/store.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** 늘 같은 가짜 그림 바이트. */
function picture(seed: number, size = 6000): Buffer {
  const parts: Buffer[] = [];
  for (let i = 0, length = 0; length < size; i++) { const part = createHash("sha256").update(`${seed}:${i}`).digest(); parts.push(part); length += part.length; }
  return Buffer.concat(parts).subarray(0, size);
}
const src = (seed: number, size?: number) => `data:image/png;base64,${picture(seed, size).toString("base64")}`;
const page = (title: string, ...seeds: number[]) => `<!doctype html><h1>${title} 😀</h1>${seeds.map(seed => `<p>설명 ${seed}</p><img src="${src(seed)}">`).join("\n")}<p>끝</p>`;

function setup() {
  if (!process.env.IAMCEO_TEST || !process.env.IAMCEO_HOME) throw new Error("Use bash scripts/check.sh server");
  const home = realpathSync(mkdtempSync(join(process.env.IAMCEO_HOME, "pictures-")));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env);
  const db = openDb(config.dbPath), store = new Store(db, new Bus());
  let open = true;
  const close = () => { if (open) { open = false; db.close(); } };
  cleanups.push(close);
  const project = store.createProject({ name: "그림 시험", cwd: home, runnerEnabled: false });
  const add = (title: string, html: string, replaces?: string, projectId = project.id) => store.createFile({ projectId, title, kind: "artifact", html, ...(replaces ? { replaces } : {}) }).id;
  const first = add("첫 판", page("첫 판", 1, 2)), second = add("둘째 판", page("둘째 판", 1, 3, 1), first);
  const ids = { first, second, plain: add("그림 없음", "<p>글만</p>"), note: store.createFile({ projectId: project.id, title: "메모", kind: "document", body: "본문" }).id };
  const raw = () => Object.fromEntries(db.query<{ id: string; html: string | null }, []>("SELECT id, html FROM files ORDER BY id").all().map(row => [row.id, row.html]));
  const served = () => Object.fromEntries(db.query<{ id: string }, []>("SELECT id FROM files ORDER BY id").all().map(row => [row.id, store.getFileHtml(row.id)]));
  const search = () => JSON.stringify(db.query("SELECT file_id, title, summary, body, body_fold FROM file_search_documents ORDER BY file_id").all());
  const version = () => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  const media = join(home, "artifact-media");
  const files = () => existsSync(media) ? readdirSync(media).filter(name => !name.startsWith(".")).flatMap(folder => readdirSync(join(media, folder)).map(name => join(media, folder, name))) : [];
  const fileOf = (seed: number) => { const hash = createHash("sha256").update(picture(seed)).digest("hex"); return join(media, hash.slice(0, 2), hash); };
  return { home, config, db, store, project, add, ids, raw, served, search, version, media, files, fileOf, close };
}

async function serve(t: ReturnType<typeof setup>) {
  const orch = new Proxy({}, { get: (_target, key) => key === "runtimeInfo" || key === "engineStatus" ? undefined : () => { throw new Error(`unexpected orchestrator call (${String(key)})`); } }) as OrchestratorApi;
  const server = await startServer({ config: t.config, store: t.store, bus: new Bus(), orch, daemon: () => ({ ready: true, buildId: "test", version: "test" }) });
  cleanups.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`, headers = { Authorization: "Bearer code", "Content-Type": "application/json" };
  return { port: server.port, get: (path: string) => fetch(base + path, { headers }), post: (path: string, body: unknown, extra: Record<string, string> = {}) => fetch(base + path, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) }) };
}

function unzipEntry(file: string, name: string): string {
  const result = Bun.spawnSync(["/usr/bin/unzip", "-p", file, name], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

describe("그림 빼기", () => {
  test("다시 끼우면 글자 하나까지 같은 조각만 뺀다", () => {
    const long = picture(9).toString("base64");
    const html = [
      `앞😀<img src="${src(1)}">`, `<img src="${src(2, 6001)}">`, `<img src="${src(3, 6002)}">`, // 채움 글자 0·2·1개
      `<img src="data:image/png;base64,${"A".repeat(PICTURE_MIN_CHARS - 4)}">`, // 짧다
      `<img src="data:image/png;base64,${long.slice(0, 5000)}\n${long.slice(5000)}">`, // 가운데 줄바꿈: 4로 나눠떨어지는 앞부분은 빼도 되고, 이어 붙이면 같다
      `<img src="data:image/png;base64,${long}A">`, // 길이가 맞지 않는다
      `<i data-x=";base64,;base64,"></i>`,
    ].join("");
    const { text, pictures } = splitPictures(html);
    let joined = "", from = 0;
    for (const p of pictures) { joined += text.slice(from, p.position) + p.bytes.toString("base64"); from = p.position; }
    expect(joined + text.slice(from)).toBe(html);
    expect(pictures.slice(0, 3).map(p => p.bytes)).toEqual([picture(1), picture(2, 6001), picture(3, 6002)]);
    expect(text).toContain("A".repeat(PICTURE_MIN_CHARS - 4));
    expect(text).toContain(`${long}A`);
    // 마지막 글자의 남는 비트가 0이 아니면(같은 바이트로 풀리지만 글자가 다르다) 그대로 둔다.
    expect(splitPictures(`x;base64,${"A".repeat(PICTURE_MIN_CHARS - 2)}B=`).pictures).toHaveLength(0);
    expect(splitPictures(`x;base64,${"A".repeat(PICTURE_MIN_CHARS - 1)}=`).pictures).toHaveLength(1);
  });
});

describe("옮기기와 되돌리기", () => {
  test("처음에는 아무것도 옮기지 않는다: 새 자료도 예전처럼 행에 통째로, DB 판도 그대로, 다시 열어도 그대로", () => {
    const t = setup();
    expect(t.raw()[t.ids.first]).toBe(page("첫 판", 1, 2));
    expect(t.files()).toEqual([]);
    expect(t.version()).toBe(MIGRATIONS.length);
    t.close();
    const again = openDb(t.config.dbPath);
    try { expect(again.query("SELECT COUNT(*) AS n FROM artifact_html_moves").get()).toEqual({ n: 0 }); } finally { again.close(); }
    expect(existsSync(t.media)).toBe(false);
  });

  test("옛 판 먼저 → 전부 → 되돌리기: html·검색 색인이 내내 같고, 그림은 한 번만, 되돌린 뒤에는 DB 바이트까지 처음과 같다", async () => {
    const t = setup();
    const raw = t.raw(), served = t.served(), search = t.search();
    const dry = await t.store.artifactPictures({ action: "move", dryRun: true });
    expect(dry).toMatchObject({ batch: { done: true, scanned: 1, changed: 1, pictures: 2 } });
    expect("batch" in dry && dry.batch.seen).toHaveLength(2);
    expect({ raw: t.raw(), files: t.files(), version: t.version() }).toEqual({ raw, files: [], version: MIGRATIONS.length });

    expect(await t.store.artifactPictures({ action: "move" })).toMatchObject({ batch: { done: true, changed: 1, pictures: 2, failed: [] } });
    expect(t.raw()[t.ids.first]!.length).toBeLessThan(300);
    expect(t.raw()[t.ids.second]).toBe(raw[t.ids.second]!); // 지금 판은 그대로다
    expect(t.files()).toHaveLength(2);
    expect(t.served()).toEqual(served);
    expect(t.search()).toBe(search);

    expect(await t.store.artifactPictures({ action: "move", all: true })).toMatchObject({ batch: { changed: 1, pictures: 3, failed: [] } });
    expect(t.files()).toHaveLength(3); // 그림 1 은 두 판에 세 번 나오지만 파일은 하나다
    for (const file of t.files()) expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(t.served()).toEqual(served);
    expect(t.search()).toBe(search);
    expect(await t.store.artifactPictures({ action: "move", all: true })).toMatchObject({ batch: { changed: 0 } });
    expect(await t.store.artifactPictures({ action: "status" })).toMatchObject({ status: { movedFiles: 2, pictures: 3, pictureBytes: 18000, olderServersBlocked: true, newFiles: false } });

    expect(await t.store.artifactPictures({ action: "put-back", dryRun: true })).toMatchObject({ batch: { changed: 2 } });
    expect(t.version()).toBe(MIGRATIONS.length + PICTURE_SCHEMA_FENCE);
    expect(await t.store.artifactPictures({ action: "put-back" })).toMatchObject({ batch: { done: true, changed: 2, pictures: 5, failed: [] } });
    expect(t.raw()).toEqual(raw);
    expect(t.search()).toBe(search);
    expect(t.version()).toBe(MIGRATIONS.length);
    expect(t.files()).toHaveLength(3); // 되돌리기는 파일을 지우지 않는다
  });

  test("묶음으로 나눠 하고, 도중에 멈춘 뒤 자리 없이 다시 불러도 남은 것부터 한다", async () => {
    const t = setup();
    for (let i = 0; i < 4; i++) t.add(`더 ${i}`, page(`더 ${i}`, 10 + i));
    const served = t.served();
    const one = await movePictures(t.db, { all: true, budgetMs: 0 });
    expect(one).toMatchObject({ done: false, scanned: 1 });
    let changed = one.changed, batches = 1;
    for (let batch = await movePictures(t.db, { all: true, budgetMs: 0 }); ; batch = await movePictures(t.db, { all: true, budgetMs: 0, cursor: batch.cursor })) {
      expect(batch.scanned).toBeLessThanOrEqual(1);
      changed += batch.changed; batches++;
      if (batch.done) break;
    }
    expect({ changed, many: batches > 4 }).toEqual({ changed: 6, many: true });
    expect(t.served()).toEqual(served);
  });

  test("파일은 행을 바꾸기 전에 쓰고 fsync 한다. 쓰지 못하면 행은 그대로다", async () => {
    const t = setup();
    const raw = t.raw();
    fs.mkdirSync(t.media, { mode: 0o500 });
    try { await expect(movePictures(t.db, { all: true })).rejects.toThrow(); }
    finally { chmodSync(t.media, 0o700); }
    expect({ raw: t.raw(), version: t.version() }).toEqual({ raw, version: MIGRATIONS.length });
    expect(await movePictures(t.db, { all: true })).toMatchObject({ changed: 2 }); // 실패가 잠금을 남기지 않는다

    // 새 자료의 길: 파일과 폴더의 fsync 가 모두 끝난 뒤에 행이 들어간다.
    await t.store.artifactPictures({ action: "new-files", on: true });
    const synced: number[] = [], rows = () => t.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM files").get()!.n, before = rows();
    const real = fs.fsyncSync, sync = spyOn(fs, "fsyncSync").mockImplementation((fd) => { synced.push(rows()); real(fd); });
    try { t.add("새 자료", page("새 자료", 40)); } finally { sync.mockRestore(); }
    expect(synced).toEqual([before, before, before]); // 그림 하나, 그 폴더, 뿌리 폴더
  });

  test("이미 있는 그림 파일이 깨져 있으면 옮길 때 바로 쓴다", async () => {
    const t = setup();
    const served = t.served();
    await movePictures(t.db, { all: true });
    await putPicturesBack(t.db);
    writeFileSync(t.fileOf(1), "깨짐");
    expect(await movePictures(t.db, { all: true })).toMatchObject({ changed: 2, failed: [] });
    expect(t.served()).toEqual(served);
  });

  test("옮긴 DB 는 이 방식을 모르는 옛 서버가 열지 않고, 이 서버는 이주와 함께 그대로 연다", async () => {
    const t = setup();
    const served = t.served();
    await movePictures(t.db, { all: true });
    // 옛 서버의 검사(db.ts supportedVersion)는 user_version > MIGRATIONS.length 면 아무것도 바꾸지 않고 멈춘다.
    expect(t.version()).toBeGreaterThan(MIGRATIONS.length);
    t.close();
    const db = openDb(t.config.dbPath);
    try {
      expect(plainSchemaVersion(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version)).toBe(MIGRATIONS.length);
      const store = new Store(db, new Bus());
      for (const [id, html] of Object.entries(served)) expect(store.getFileHtml(id)).toBe(html);
      // 옮긴 채로 앞 스키마에서 올라와도 표시는 남는다.
      db.exec(`PRAGMA user_version = ${PICTURE_SCHEMA_FENCE + MIGRATIONS.length + 1}`);
    } finally { db.close(); }
    expect(() => openDb(t.config.dbPath)).toThrow("미래 DB 스키마");
  });

  test("업그레이드 되돌리기의 판단: 스키마가 올랐거나 그 뒤에 그림을 옮겼을 때만 옛 DB 사본이 필요하다", () => {
    const moved = 33 + PICTURE_SCHEMA_FENCE;
    expect([needsOlderDatabase(33, 33), needsOlderDatabase(33, 34), needsOlderDatabase(33, moved), needsOlderDatabase(moved, moved), needsOlderDatabase(moved, 33), needsOlderDatabase(moved, 34)])
      .toEqual([false, true, true, false, false, true]);
    expect([picturesMovedSince(33, moved), picturesMovedSince(moved, moved), picturesMovedSince(33, 34)]).toEqual([true, false, false]);
  });
});

describe("새 자료", () => {
  test("설정을 켰을 때만 그림을 파일로 담는다. 되돌리기가 설정도 끈다", async () => {
    const t = setup();
    await t.store.artifactPictures({ action: "new-files", on: true });
    const html = page("새 자료", 5, 6);
    const id = t.add("새 자료", html);
    expect(t.files()).toHaveLength(2);
    expect(t.raw()[id]!.length).toBeLessThan(300);
    expect(t.store.getFileHtml(id)).toBe(html);
    // 짝 없는 글자가 든 html 은 DB 가 바꿔 넣으므로 손대지 않는다: 설정이 꺼졌을 때와 같은 값이 나온다.
    const odd = t.add("깨진 글자", html + "\ud800");
    expect(t.raw()[odd]!.length).toBeGreaterThan(16000);
    expect(t.store.getFileHtml(odd)).toBe(t.raw()[odd]!);
    expect(t.version()).toBe(MIGRATIONS.length + PICTURE_SCHEMA_FENCE);
    await t.store.artifactPictures({ action: "put-back" });
    expect(t.raw()[id]).toBe(html);
    const after = t.add("그다음 자료", page("그다음 자료", 7));
    expect(t.raw()[after]).toBe(page("그다음 자료", 7));
  });

  test("그림 파일을 쓰지 못하면 예전처럼 DB 에 통째로 넣는다(자료 올리기는 실패하지 않는다)", async () => {
    const t = setup();
    await t.store.artifactPictures({ action: "new-files", on: true });
    writeFileSync(t.media, "폴더 자리에 파일");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try { const id = t.add("새 자료", page("새 자료", 5)); expect(t.raw()[id]).toBe(page("새 자료", 5)); } finally { warn.mockRestore(); }
  });
});

describe("읽는 길", () => {
  test("앱의 원본·render, 프로젝트 내보내기가 옮기기 전과 바이트까지 같다. readiness 도 그대로 통과한다", async () => {
    const t = setup(), http = await serve(t);
    const now = new Date("2026-12-23T00:00:00Z");
    const read = async () => {
      const bodies: string[] = [];
      for (const id of [t.ids.first, t.ids.second, t.ids.plain]) for (const query of ["", "?render=1"]) {
        const response = await http.get(`/api/files/${id}/artifact${query}`);
        expect(response.status).toBe(200);
        bodies.push(await response.text());
      }
      const zip = join(t.home, "out.zip"), exported = await exportProjectZip(t.store, t.config, t.project.id, now);
      writeFileSync(zip, new Uint8Array(await new Response(exported.stream).arrayBuffer()));
      return { bodies, files: unzipEntry(zip, "files.json"), manifest: unzipEntry(zip, "manifest.json") };
    };
    const before = await read();
    expect(JSON.parse(before.files).map((file: { html: string | null }) => file.html)).toEqual([page("첫 판", 1, 2), page("둘째 판", 1, 3, 1), "<p>글만</p>", null]);
    expect(await (await http.post("/api/artifact-pictures", { action: "move", all: true })).json()).toMatchObject({ batch: { changed: 2 } });
    expect(await read()).toEqual(before);
    const readiness = await http.get("/api/readiness");
    expect({ status: readiness.status, schema: (await readiness.json() as { schema: unknown }).schema }).toEqual({ status: 200, schema: { version: MIGRATIONS.length, supportedVersion: MIGRATIONS.length } });
  });

  test("그림 파일이 없거나 깨지면 그 자료만 코드가 든 오류다. 그림 빠진 html 을 내주지 않는다", async () => {
    const t = setup(), http = await serve(t);
    const intact = t.add("다른 그림", page("다른 그림", 8)), search = t.search();
    await movePictures(t.db, { all: true });
    const broken = async (id: string) => {
      expect(() => t.store.getFileHtml(id)).toThrow(ApiError);
      for (const query of ["", "?render=1"]) {
        const response = await http.get(`/api/files/${id}/artifact${query}`);
        expect({ status: response.status, body: await response.json() }).toMatchObject({ status: 404, body: { code: "artifact_picture_missing" } });
      }
    };
    rmSync(t.fileOf(2)); // 첫 판만 쓰는 그림
    await broken(t.ids.first);
    expect(t.store.getFileHtml(t.ids.second)).toBe(page("둘째 판", 1, 3, 1));
    const flipped = picture(3); flipped[100]! ^= 1;
    writeFileSync(t.fileOf(3), flipped); // 크기는 같고 내용이 다르다
    await broken(t.ids.second);
    expect(t.store.getFileHtml(intact)).toBe(page("다른 그림", 8));
    await expect(exportProjectZip(t.store, t.config, t.project.id)).rejects.toMatchObject({ code: "artifact_picture_missing" });
    expect(readdirSync(join(t.home, "exports"))).toEqual([]);
    // 검색 색인은 그림 파일이 없어도 본문 글로 다시 만들 수 있다.
    t.db.query("UPDATE files SET title = title WHERE id = ?").run(t.ids.first);
    const { refreshFileSearchIndex } = await import("../server/store.ts");
    refreshFileSearchIndex(t.db);
    expect(t.search()).toBe(search);
    // 되돌리기: 못 되돌린 자료를 말하고, 옛 서버를 막는 표시는 남는다. 파일을 되살리면 끝까지 된다.
    expect(await putPicturesBack(t.db)).toMatchObject({ done: true, changed: 1, failed: [t.ids.first, t.ids.second].sort() });
    expect(t.version()).toBe(MIGRATIONS.length + PICTURE_SCHEMA_FENCE);
    writeFileSync(t.fileOf(2), picture(2)); writeFileSync(t.fileOf(3), picture(3));
    expect(await putPicturesBack(t.db)).toMatchObject({ changed: 2, failed: [] });
    expect(t.raw()[t.ids.first]).toBe(page("첫 판", 1, 2));
    expect(t.version()).toBe(MIGRATIONS.length);
  });

  test("색인은 옮기기 전 html 의 앞 65,536자로 만든다(그림 뒤의 글이 새로 잡히거나 빠지지 않는다)", async () => {
    const t = setup();
    const inside = t.add("경계", `<p>가나다</p><img src="${src(20, 30000)}"><p>${"😀본문".repeat(4000)}</p><img src="${src(21, 60000)}"><p>경계 뒤의 글</p>`);
    const search = t.search();
    expect(search).toContain("😀본문");
    expect(search).not.toContain("경계 뒤의 글");
    await t.store.artifactPictures({ action: "move", all: true });
    expect(t.raw()[inside]!).toContain("경계 뒤의 글");
    expect(t.search()).toBe(search);
  });
});

describe("백업과 복원", () => {
  test("스냅샷에 그림 파일이 함께 들고, 복원한 홈의 html 이 같다. 빠지거나 상한 스냅샷은 통과하지 못한다", async () => {
    const t = setup(), backupDir = join(t.home, "backups");
    const plain = createBackup({ home: t.home, backupDir, now: new Date("2026-12-20T00:00:00Z") });
    expect(plain.manifest).not.toHaveProperty("artifactPictures"); // 옮긴 것이 없으면 스냅샷 모양이 예전과 같다(이전 판도 읽는다)
    const served = t.served();
    await movePictures(t.db, { all: true });
    const snapshot = createBackup({ home: t.home, backupDir, now: new Date("2026-12-21T00:00:00Z") });
    expect(snapshot.manifest.schemaVersion).toBe(MIGRATIONS.length);
    expect(snapshot.manifest.artifactPictures).toHaveLength(3);

    const destination = join(mkdtempSync(join(tmpdir(), "pictures-restore-")), "home");
    restoreBackup({ snapshotDir: snapshot.directory, destinationHome: destination, mode: "clone" });
    verifyRestoredHome(destination);
    const db = openDb(join(destination, "iamceo.db"));
    try {
      const store = new Store(db, new Bus());
      for (const [id, html] of Object.entries(served)) expect(store.getFileHtml(id)).toBe(html);
    } finally { db.close(); }

    const inside = t.fileOf(1).replace(t.media, join(snapshot.directory, "artifact-media"));
    const bytes = readFileSync(inside);
    writeFileSync(inside, Buffer.concat([bytes.subarray(1), bytes.subarray(0, 1)]));
    expect(() => verifyBackup(snapshot.directory)).toThrow("hash mismatch");
    writeFileSync(inside, bytes);
    verifyBackup(snapshot.directory);
    const path = join(snapshot.directory, "manifest.json"), manifest = readFileSync(path, "utf8"), edited = JSON.parse(manifest);
    edited.artifactPictures.pop();
    writeFileSync(path, JSON.stringify(edited));
    expect(() => verifyBackup(snapshot.directory)).toThrow("picture inventory mismatch");

    writeFileSync(path, manifest);

    // 라이브의 그림이 없거나 깨지면 앞선 백업에서 되살려 온전한 백업을 만들고, 그 자료도 다시 열린다.
    const flipped = picture(3); flipped[100]! ^= 1;
    rmSync(t.fileOf(1)); writeFileSync(t.fileOf(3), flipped);
    const healed = createBackup({ home: t.home, backupDir, now: new Date("2026-12-22T00:00:00Z") });
    expect(healed.manifest.artifactPictures).toHaveLength(3);
    expect(healed.manifest).not.toHaveProperty("missingArtifactPictures");
    expect(t.served()).toEqual(served);
  });

  test("어느 백업에도 없는 그림 하나 때문에 백업이 멈추지 않는다: 빠졌다고 적고 나머지를 담아 복원되고, 점검이 자료를 알린다", async () => {
    const t = setup(), backupDir = join(t.home, "backups"), served = t.served();
    await movePictures(t.db, { all: true });
    rmSync(t.fileOf(2)); // 첫 판만 쓴다
    const manager = new BackupManager({ home: t.home, backupDir, log: () => {} });
    const snapshot = (await manager.run(true))!;
    const missing = { count: 1, files: [t.ids.first] };
    expect(manager.status()).toMatchObject({ failing: false, missingPictures: missing });
    expect(snapshot.manifest.artifactPictures).toHaveLength(2);
    expect(snapshot.manifest.missingArtifactPictures).toEqual([{ size: 6000, sha256: createHash("sha256").update(picture(2)).digest("hex"), files: [t.ids.first] }]);
    // 서버를 다시 켜도 안다.
    const restarted = new BackupManager({ home: t.home, backupDir, log: () => {} });
    expect(await restarted.run()).toBeNull();
    expect(restarted.status().missingPictures).toEqual(missing);

    const destination = join(mkdtempSync(join(tmpdir(), "pictures-lost-")), "home");
    restoreBackup({ snapshotDir: snapshot.directory, destinationHome: destination, mode: "clone" });
    verifyRestoredHome(destination);
    const db = openDb(join(destination, "iamceo.db"));
    try {
      const store = new Store(db, new Bus());
      expect(store.getFileHtml(t.ids.second)).toBe(served[t.ids.second]!);
      expect(() => store.getFileHtml(t.ids.first)).toThrow(ApiError);
    } finally { db.close(); }

    // 적지 않고 빠진 그림은 여전히 검증을 통과하지 못한다.
    const path = join(snapshot.directory, "manifest.json"), edited = JSON.parse(readFileSync(path, "utf8"));
    delete edited.missingArtifactPictures;
    writeFileSync(path, JSON.stringify(edited));
    expect(() => verifyBackup(snapshot.directory)).toThrow("picture inventory mismatch");

    // 옛 판으로 내리는 길: 그대로는 막히고, 없는 그림만 비우면 끝까지 된다.
    expect(await t.store.artifactPictures({ action: "status" })).toMatchObject({ status: { missingFiles: [t.ids.first] } });
    expect(await putPicturesBack(t.db)).toMatchObject({ changed: 1, failed: [t.ids.first] });
    const opened = await putPicturesBack(t.db, { allowMissing: true });
    expect(opened).toMatchObject({ changed: 1, failed: [], withoutPictures: [t.ids.first] });
    expect(t.version()).toBe(MIGRATIONS.length);
    const html = t.store.getFileHtml(t.ids.first)!;
    expect(html).toContain(src(1));
    expect(html).toContain("<p>설명 2</p><img src=\"data:image/png;base64,iVBOR");
  });

  test("되돌리기는 없어진 그림을 백업 폴더에서 먼저 되살린다", async () => {
    const t = setup(), raw = t.raw();
    await movePictures(t.db, { all: true });
    createBackup({ home: t.home, backupDir: join(t.home, "backups") });
    rmSync(t.media, { recursive: true });
    expect(await putPicturesBack(t.db)).toMatchObject({ changed: 2, failed: [] });
    expect(t.raw()).toEqual(raw);
    expect(t.version()).toBe(MIGRATIONS.length);
  });
});

describe("정리", () => {
  test("어느 판이든 가리키는 그림은 건드리지 않는다. 아무도 안 쓰고 하루 지난 것만, 기본은 보기만, 지우지 않고 옮긴다", async () => {
    const t = setup();
    await movePictures(t.db, { all: true });
    const old = new Date(Date.now() - 3 * 86_400_000), later = Date.now() + 2 * 86_400_000;
    const { sweepPictures } = await import("../server/artifact-pictures.ts");
    expect(sweepPictures(t.db, { apply: true, now: later })).toEqual({ files: 0, bytes: 0 });
    await putPicturesBack(t.db);
    await movePictures(t.db); // 첫 판(옛 판)만: 그림 1·2 는 쓰이고 3 은 아무도 안 쓴다
    for (const file of t.files()) utimesSync(file, old, old);
    expect(sweepPictures(t.db, { apply: true })).toEqual({ files: 0, bytes: 0 }); // 하루가 안 됐다(ctime)
    expect(sweepPictures(t.db, { now: later })).toEqual({ files: 1, bytes: 6000 });
    expect(existsSync(t.fileOf(3))).toBe(true);
    const swept = sweepPictures(t.db, { apply: true, now: later });
    expect(swept).toMatchObject({ files: 1, bytes: 6000 });
    expect(readdirSync(swept.folder!)).toHaveLength(1);
    expect([1, 2, 3].map(seed => existsSync(t.fileOf(seed)))).toEqual([true, true, false]);
    expect(t.served()[t.ids.first]).toBe(page("첫 판", 1, 2));
  });

  test("프로젝트를 지우면 그 프로젝트만 쓰던 그림 파일만 함께 지운다", async () => {
    const t = setup();
    const doomed = t.store.createProject({ name: "지울 프로젝트", cwd: t.home, runnerEnabled: false });
    t.add("지울 자료", page("지울 자료", 1, 30), undefined, doomed.id);
    await movePictures(t.db, { all: true });
    t.db.query("UPDATE projects SET archived = 1 WHERE id = ?").run(doomed.id);
    const deleted = t.store.deleteArchivedProject(doomed.id);
    expect(deleted.pictures).toHaveLength(1);
    expect(removeDeletedProjectFiles(t.config, deleted)).toMatchObject({ failed: 0 });
    expect([existsSync(t.fileOf(1)), existsSync(t.fileOf(30))]).toEqual([true, false]);
    expect(t.store.getFileHtml(t.ids.first)).toBe(page("첫 판", 1, 2));
  });
});

describe("명령줄과 서버", () => {
  const cli = (home: string, ...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "..", "bin", "iamceo.ts"), "files", "pictures", ...args], { env: { ...process.env, IAMCEO_HOME: home, IAMCEO_PORT: "0", IAMCEO_LANG: "ko" }, stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };

  test("서버가 꺼져 있으면 바로: 상태 → 시험 실행 → 옮기기 → 압축 → 되돌리기", () => {
    const t = setup();
    for (let i = 0; i < 5; i++) t.add(`큰 자료 ${i}`, page(`큰 자료 ${i}`, 1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3));
    const raw = t.raw();
    t.close();
    expect(cli(t.home).out).toContain("옮긴 자료가 없습니다");
    expect(cli(t.home, "move", "--all", "--dry-run").out).toContain("시험 실행(바꾼 것 없음): 자료 7개의 그림 65개");
    expect(existsSync(t.media)).toBe(false);
    const moved = cli(t.home, "move", "--all");
    expect({ code: moved.code, out: moved.out }).toMatchObject({ code: 0, out: expect.stringContaining("put-back") });
    const compact = JSON.parse(cli(t.home, "compact", "--json").out) as { before: number; after: number };
    expect(compact.after).toBeLessThan(compact.before - 300_000);
    expect(cli(t.home, "put-back").out).toContain("이제 0.3.4 이하 서버도 이 DB를 엽니다");
    const db = openDb(t.config.dbPath);
    try { expect(Object.fromEntries(db.query<{ id: string; html: string | null }, []>("SELECT id, html FROM files ORDER BY id").all().map(row => [row.id, row.html]))).toEqual(raw); } finally { db.close(); }
    for (const args of [["move", "--apply"], ["new-files"], ["new-files", "maybe"], ["erase"], ["put-back", "--all"]]) expect(cli(t.home, ...args)).toMatchObject({ code: 1, err: expect.stringContaining("쓰는 법") });
  });

  test("켜져 있는 서버를 거치는 길도 같다. 한 번에 하나만 돌고, 이 Mac 밖에서는 막는다", async () => {
    const t = setup(), http = await serve(t);
    const served = t.served();
    const { formatPictures, picturesViaServer, runPictureBatches } = await import("../bin/iamceo.ts");
    const config = { ...t.config, port: http.port };
    const totals = await runPictureBatches(action => picturesViaServer(config, action), { action: "move", all: true });
    expect(totals).toMatchObject({ changed: 2, pictures: 5, failed: [] });
    expect(formatPictures(totals)).toMatch(/자료 2개의 그림 5개를 옮겼습니다|Moved 5 picture\(s\) of 2 artifact\(s\)/);
    expect(t.served()).toEqual(served);
    const busy = putPicturesBack(t.db);
    const refusals = await Promise.allSettled([movePictures(t.db, { all: true }), t.store.artifactPictures({ action: "sweep", apply: true })]);
    for (const refusal of refusals) expect(refusal).toMatchObject({ status: "rejected", reason: expect.any(ArtifactPicturesBusyError) });
    expect(await busy).toMatchObject({ changed: 2 });
    const taken = spyOn(t.store, "artifactPictures").mockRejectedValueOnce(new ArtifactPicturesBusyError());
    try {
      const refused = await http.post("/api/artifact-pictures", { action: "move" });
      expect({ status: refused.status, body: await refused.json() }).toMatchObject({ status: 409, body: { code: "artifact_pictures_busy" } });
    } finally { taken.mockRestore(); }
    expect(await (await http.post("/api/artifact-pictures", { action: "status" }, { "X-Forwarded-For": "100.64.0.9" })).json()).toMatchObject({ code: "LOCAL_ONLY" });
    expect((await http.post("/api/artifact-pictures", { action: "erase" })).status).toBe(400);
  });
});
