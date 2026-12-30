// 큰 영상 올리기(server/video-uploads.ts): 조각으로 받기, 끊긴 자리에서 잇기, 한도, 남은 자리, 지우기, 전달 글의 장면 그림, 백업과 복원.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { backupFile, createBackup } from "../server/backup.ts";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { attachmentLines } from "../server/delivery-text.ts";
import { guessMime, MAX_UPLOAD_BYTES } from "../server/files.ts";
import { startServer } from "../server/http.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import { attachmentsFor } from "../server/owner-delivery.ts";
import { restoreBackup, verifyRestoredHome } from "../server/restore.ts";
import { Store } from "../server/store.ts";
import { UNSENT_QUIET_MS, unsentAttachments } from "../server/unsent-attachments.ts";
import { MAX_SCENE_SHEET_BYTES, MAX_VIDEO_BYTES, VIDEO_IDLE_MS, VIDEO_PART_BYTES, VIDEO_SPACE_RESERVE_BYTES, VideoUploads } from "../server/video-uploads.ts";
import type { Attachment, VideoUploadStatus } from "../shared/types.ts";

const MB = 1024 * 1024;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function setup() {
  if (!process.env.IAMCEO_TEST || !process.env.IAMCEO_HOME) throw new Error("Use bun run test:server");
  const home = mkdtempSync(join(process.env.IAMCEO_HOME, "video-"));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), bus = new Bus(), store = new Store(openDb(config.dbPath), bus);
  const orch = new Orchestrator({ secretaryAlways: false, config, store, runners: new Map(), notifier: () => {} });
  const disk = { free: 100 * 1024 * MB }, clock = { ahead: 0 };
  const server = await startServer({ config, store, bus, orch, videoUploads: { freeBytes: () => disk.free, now: () => Date.now() + clock.ahead } });
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await orch.shutdown(); await server.stop(); } };
  cleanups.push(async () => { await stop(); store.db.close(); });
  const base = server.urls[0]!, auth = { Authorization: "Bearer code" };
  const call = async <T = VideoUploadStatus>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T & { code?: string } }> => {
    const raw = body instanceof Uint8Array;
    const response = await fetch(`${base}/api/uploads/video${path}`, { method, headers: { ...auth, ...(body === undefined || raw ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: raw ? body as Uint8Array<ArrayBuffer> : JSON.stringify(body) }), signal: AbortSignal.timeout(20_000) });
    return { status: response.status, body: await response.json() as T & { code?: string } };
  };
  const start = async (name: string, size: number) => (await call("POST", "", { name, size })).body.id;
  const incoming = () => existsSync(join(config.uploadsDir, ".incoming")) ? readdirSync(join(config.uploadsDir, ".incoming")) : [];
  return { home, config, store, server, base, auth, call, start, incoming, disk, clock, stop };
}
type T = Awaited<ReturnType<typeof setup>>;

const bytes = (size: number): Uint8Array<ArrayBuffer> => { const out = new Uint8Array(size); for (let i = 0; i < size; i += 997) out[i] = (i / 997) % 251; return out; };
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const jpeg = (size = 1000) => { const out = bytes(size); out.set([0xff, 0xd8, 0xff]); return out; };

async function sendAll(t: T, id: string, data: Uint8Array, from = 0): Promise<void> {
  for (let offset = from; offset < data.length;) {
    const sent = await t.call("PUT", `/${id}?offset=${offset}`, data.slice(offset, offset + VIDEO_PART_BYTES));
    expect(sent.status).toBe(200);
    expect(sent.body.offset).toBeGreaterThan(offset);
    offset = sent.body.offset;
  }
}

/** 조각의 앞부분만 보내고 선을 뽑는다. */
async function cutOff(t: T, id: string, offset: number, part: Uint8Array, sent: number, hold = false): Promise<() => void> {
  const url = new URL(t.base), socket = connect(Number(url.port), url.hostname);
  socket.on("error", () => {});
  await new Promise<void>(resolve => socket.once("connect", () => resolve()));
  socket.write(`PUT /api/uploads/video/${id}?offset=${offset} HTTP/1.1\r\nHost: ${url.host}\r\nAuthorization: Bearer code\r\nContent-Length: ${part.length}\r\n\r\n`);
  await new Promise<void>(resolve => { socket.write(part.slice(0, sent), () => resolve()); });
  await Bun.sleep(150);
  if (!hold) { socket.destroy(); await Bun.sleep(50); }
  return () => socket.destroy();
}

describe("받기", () => {
  test("50MB 를 넘는 .mov 를 조각으로 받아 그대로 첨부로 만든다. 다시 끝내기를 불러도 같은 첨부다", async () => {
    const t = await setup(), data = bytes(MAX_UPLOAD_BYTES + 3 * MB + 17);
    const started = await t.call("POST", "", { name: "../화면 녹화.mov", type: "video/quicktime", size: data.length });
    expect([started.status, started.body.offset, started.body.partBytes]).toEqual([201, 0, VIDEO_PART_BYTES]);
    const { id } = started.body;
    expect((await t.call("POST", `/${id}/finish`, {})).body.code).toBe("upload_incomplete");
    await sendAll(t, id, data);
    const done = await t.call<Attachment>("POST", `/${id}/finish`, {});
    expect([done.status, done.body.name, done.body.mime, done.body.size, done.body.scenes]).toEqual([200, "화면 녹화.mov", "video/quicktime", data.length, undefined]);
    expect(hash(readFileSync(done.body.path))).toBe(hash(data));
    expect((await t.call<Attachment>("POST", `/${id}/finish`, {})).body.id).toBe(done.body.id);
    expect(t.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM attachments").get()!.n).toBe(1);
    expect(t.incoming()).toEqual([]);
    const shown = await fetch(t.base + done.body.url, { headers: t.auth });
    expect([shown.headers.get("content-type"), shown.headers.get("content-disposition")?.split(";")[0]]).toEqual(["video/quicktime", "inline"]);
    await shown.body?.cancel();
  });

  test("서버는 이 기능을 알린다. 이름만으로도 iPhone 의 .mov 를 영상으로 안다", async () => {
    const t = await setup();
    const { capabilities } = await (await fetch(`${t.base}/api/capabilities`, { headers: t.auth })).json() as { capabilities: { videoUploads?: boolean } };
    expect(capabilities.videoUploads).toBe(true);
    expect(guessMime("IMG_0001.MOV")).toBe("video/quicktime");
    expect(guessMime("a.mp4", "application/octet-stream")).toBe("video/mp4");
  });

  test("선이 끊기면 온 데까지 남고, 거기서 이어 받은 파일이 원본과 같다", async () => {
    const t = await setup(), data = bytes(12 * MB), id = await t.start("a.mp4", data.length);
    await cutOff(t, id, 0, data.slice(0, VIDEO_PART_BYTES), 3 * MB);
    const { offset } = (await t.call("GET", `/${id}`)).body;
    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThanOrEqual(3 * MB);
    // 처음부터 다시 보내면 어긋났다고 답한다(앞부분을 두 번 쓰지 않는다).
    expect((await t.call("PUT", `/${id}?offset=0`, data.slice(0, MB))).body.code).toBe("upload_offset_mismatch");
    await sendAll(t, id, data, offset);
    const done = await t.call<Attachment>("POST", `/${id}/finish`, {});
    expect(hash(readFileSync(done.body.path))).toBe(hash(data));
  });

  test("끊긴 줄 모르는 앞 요청이 남아 있어도 새 요청이 기다리지 않고 잇는다", async () => {
    const t = await setup(), data = bytes(9 * MB), id = await t.start("a.mp4", data.length);
    const release = await cutOff(t, id, 0, data.slice(0, VIDEO_PART_BYTES), 2 * MB, true);
    try {
      const { offset } = (await t.call("GET", `/${id}`)).body;
      await sendAll(t, id, data, offset);
      const done = await t.call<Attachment>("POST", `/${id}/finish`, {});
      expect(hash(readFileSync(done.body.path))).toBe(hash(data));
    } finally { release(); }
  });

  test("같은 자리에 조각이 둘 함께 와도 섞이지 않는다", async () => {
    const t = await setup(), data = bytes(VIDEO_PART_BYTES), id = await t.start("a.mp4", data.length);
    const both = await Promise.all([1, 2].map(() => t.call("PUT", `/${id}?offset=0`, data)));
    expect(both.map(item => item.status).toSorted()[0]).toBe(200);
    const { offset } = (await t.call("GET", `/${id}`)).body;
    await sendAll(t, id, data, offset);
    expect(hash(readFileSync((await t.call<Attachment>("POST", `/${id}/finish`, {})).body.path))).toBe(hash(data));
  });
});

describe("거절과 지우기", () => {
  test("1GB 를 넘는 영상, 영상이 아닌 파일, 알린 크기를 넘는 조각은 받지 않는다", async () => {
    const t = await setup();
    const refused = async (body: unknown) => { const { status, body: { code } } = await t.call("POST", "", body); return [status, code]; };
    expect(await refused({ name: "a.mp4", size: MAX_VIDEO_BYTES + 1 })).toEqual([413, "video_too_large"]);
    expect(await refused({ name: "a.zip", type: "application/zip", size: 10 })).toEqual([400, "upload_not_video"]);
    expect(await refused({ name: "a.mp4", size: 0 })).toEqual([400, "invalid_body"]);
    const id = await t.start("a.mp4", 1000);
    expect((await t.call("PUT", `/${id}?offset=0`, bytes(1001))).body.code).toBe("upload_part_too_large");
    const large = await t.start("b.mp4", 20 * MB);
    expect((await t.call("PUT", `/${large}?offset=0`, bytes(VIDEO_PART_BYTES + 1))).body.code).toBe("upload_part_too_large");
    expect((await fetch(`${t.base}/api/uploads/video`, { method: "POST", body: "{}" })).status).toBe(401);
  });

  test("받고 나면 자리가 모자랄 영상은 시작하지 않는다. 먼저 받기로 한 영상의 몫도 센다", async () => {
    const t = await setup();
    t.disk.free = VIDEO_SPACE_RESERVE_BYTES + 100 * MB;
    expect((await t.call("POST", "", { name: "a.mp4", size: 60 * MB })).status).toBe(201);
    const second = await t.call("POST", "", { name: "b.mp4", size: 60 * MB });
    expect([second.status, second.body.code]).toEqual([507, "upload_no_space"]);
    expect(t.incoming()).toHaveLength(1);
  });

  test("취소하면 반쯤 받은 파일을 바로 지우고, 그 뒤의 조각은 받지 않는다", async () => {
    const t = await setup(), id = await t.start("a.mp4", 9 * MB);
    await t.call("PUT", `/${id}?offset=0`, bytes(MB));
    expect(t.incoming()).toEqual([id]);
    expect((await t.call("DELETE", `/${id}`)).status).toBe(200);
    expect(t.incoming()).toEqual([]);
    expect((await t.call("PUT", `/${id}?offset=${MB}`, bytes(MB))).body.code).toBe("upload_expired");
    expect((await t.call("DELETE", `/${id}`)).status).toBe(200);
  });

  test("한 시간 동안 소식이 없으면 지운다. 서버가 꺼질 때와 앞 서버가 남긴 것도 지운다", async () => {
    const t = await setup(), old = await t.start("a.mp4", 9 * MB);
    t.clock.ahead = VIDEO_IDLE_MS + 1000;
    const fresh = await t.start("b.mp4", 9 * MB);
    await Bun.sleep(20);
    expect(t.incoming()).toEqual([fresh]);
    expect((await t.call("GET", `/${old}`)).status).toBe(404);
    await t.stop();
    expect(t.incoming()).toEqual([]);
    const left = join(t.config.uploadsDir, ".incoming", "vu_left");
    mkdirSync(left, { recursive: true }); writeFileSync(join(left, "video"), "반쯤");
    new VideoUploads({ uploadsDir: t.config.uploadsDir, store: t.store, references: () => ({ isReferenced: () => false }) });
    expect(t.incoming()).toEqual([]);
  });

  test("예전 첨부 길은 그대로다: 50MB 까지는 받고 넘으면 같은 답이다", async () => {
    const t = await setup();
    const send = async (size: number) => {
      const form = new FormData();
      form.append("file", new File([new Uint8Array(size)], "a.mov", { type: "video/quicktime" }));
      const response = await fetch(`${t.base}/api/uploads`, { method: "POST", headers: t.auth, body: form });
      return { status: response.status, body: await response.json() as Attachment & { code?: string; error?: string } };
    };
    const ok = await send(MB), large = await send(MAX_UPLOAD_BYTES + 1);
    expect([ok.status, Object.keys(ok.body).toSorted()]).toEqual([200, ["id", "isImage", "mime", "name", "path", "size", "url"]]);
    expect([large.status, large.body.code, large.body.error]).toEqual([413, "file_too_large", "파일은 50MB 까지 올릴 수 있습니다"]);
  });
});

describe("장면 그림", () => {
  async function withScenes(t: T): Promise<Attachment> {
    const data = bytes(5000), id = await t.start("녹화.mp4", data.length);
    await sendAll(t, id, data);
    expect((await t.call("PUT", `/${id}/scenes/1`, jpeg(2000))).status).toBe(200);
    expect((await t.call("PUT", `/${id}/scenes/0`, jpeg(1000))).status).toBe(200);
    return (await t.call<Attachment>("POST", `/${id}/finish`, { scenes: { seconds: 192.4, count: 12 } })).body;
  }

  test("그림이 아닌 것과 없는 자리는 받지 않는다", async () => {
    const t = await setup(), id = await t.start("a.mp4", 10);
    for (const [index, body] of [["0", bytes(10)], ["8", jpeg()], ["x", jpeg()], ["0", jpeg(MAX_SCENE_SHEET_BYTES + 1)]] as const) {
      expect((await t.call("PUT", `/${id}/scenes/${index}`, body)).body.code).toBe("upload_scene_invalid");
    }
  });

  test("영상에 딸려 저장되고, 받는 세션의 폴더로 함께 복제되고, 전달 글에 한 줄로 실린다", async () => {
    const t = await setup(), video = await withScenes(t);
    expect(video.scenes).toMatchObject({ seconds: 192.4, count: 12 });
    expect(video.scenes!.sheets.map(sheet => [sheet.name, sheet.size, sheet.isImage])).toEqual([["scenes-1.jpg", 1000, true], ["scenes-2.jpg", 2000, true]]);
    expect(t.store.getAttachment(video.id)).toEqual(video);
    const lines = attachmentLines(attachmentsFor(t.home, { id: "m_test" }, [video]));
    const inbox = join(t.home, "inbox", "m_test"), [one, two] = video.scenes!.sheets.map(sheet => join(inbox, `${sheet.id}-${sheet.name}`));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`첨부: ${join(inbox, `${video.id}-녹화.mp4`)} (video/mp4, 4.9KB)`);
    expect(lines[1]).toStartWith(`영상 장면: ${one}, ${two} (길이 3:12 에서 고르게 뽑은 12장면`);
    expect([one!, two!].every(existsSync)).toBe(true);
    // 장면 그림이 없는 첨부의 줄은 예전과 같다.
    expect(attachmentLines([{ ...video, scenes: undefined }])).toHaveLength(1);
  });

  test("보낸 영상의 그림은 안 보낸 첨부로 치우지 않고, 프로젝트를 지우면 영상과 함께 지운다", async () => {
    const t = await setup(), video = await withScenes(t), sheets = video.scenes!.sheets.map(sheet => sheet.id);
    const unsent = async () => (await unsentAttachments(t.store.db, { uploadsDir: t.config.uploadsDir, inboxDir: t.config.inboxDir, before: Date.now() + UNSENT_QUIET_MS })).map(item => item.id).toSorted();
    expect(await unsent()).toEqual([video.id, ...sheets].toSorted());
    const project = t.store.createProject({ name: "예시", cwd: t.home, runnerEnabled: false }).id;
    t.store.createMessage({ projectId: project, mine: true, who: "대표", kind: "나", body: "", attachments: [t.store.getAttachment(video.id)!] });
    expect(await unsent()).toEqual([]);
    t.store.patchProject(project, { archived: true });
    expect(t.store.deleteArchivedProject(project).attachments.map(item => item.id).toSorted()).toEqual([video.id, ...sheets].toSorted());
  });

  test("백업에 담기고, 복원하면 영상과 그림의 경로가 새 자리를 가리킨다", async () => {
    const t = await setup(), video = await withScenes(t);
    const project = t.store.createProject({ name: "예시", cwd: t.home, runnerEnabled: false }).id;
    const { id } = t.store.createMessage({ projectId: project, mine: true, who: "대표", kind: "나", body: "", attachments: [t.store.getAttachment(video.id)!] });
    await t.stop();
    const snapshot = createBackup({ home: t.home, backupDir: join(t.home, "..", `backups-${Date.now()}`) });
    expect(snapshot.manifest.attachments).toHaveLength(3);
    const destination = join(t.home, "..", `restored-${Date.now()}`);
    restoreBackup({ snapshotDir: snapshot.directory, destinationHome: destination, mode: "same-host" });
    verifyRestoredHome(destination);
    const db = openDb(join(destination, "iamceo.db"));
    cleanups.push(() => db.close());
    const restored = new Store(db, new Bus()), [sent] = restored.requireMessage(id).attachments, stored = restored.getAttachment(video.id)!;
    for (const file of [sent!, stored]) for (const item of [file, ...file.scenes!.sheets]) {
      expect(item.path.startsWith(join(realpathSync(destination), "uploads"))).toBe(true);
      expect(existsSync(item.path)).toBe(true);
    }
  });
});

test("백업은 큰 첨부도 바이트 그대로 담고, 고친 적 없는 원본과 해시가 같다", async () => {
  const t = await setup(), data = bytes(20 * MB + 3), source = join(t.home, "large.bin"), copy = join(t.home, "copy.bin");
  writeFileSync(source, data);
  expect(backupFile(source, copy)).toEqual({ size: data.length, sha256: hash(data) });
  expect(hash(readFileSync(copy))).toBe(hash(data));
});
