// 큰 영상 올리기(capabilities.videoUploads). 앱이 영상을 조각으로 나눠 보내고, 서버는 받는 대로 디스크에 쓴다(메모리에 통째로 두지 않는다).
// 끊기면 받은 데까지에서 이어 받고, 한 시간 동안 소식이 없거나 취소했거나 서버가 꺼지면 반쯤 받은 파일을 지운다.
// 50MB 까지의 첨부(POST /api/uploads)는 그대로다. 받는 중인 파일은 uploads/.incoming 에만 두고, 다 받은 뒤에 첨부 자리로 옮긴다.
import { lstatSync, mkdirSync, rmSync, statfsSync } from "node:fs";
import { open, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { Attachment, VideoUploadStatus } from "../shared/types.ts";
import { ERROR_CODES, type ErrorCode } from "../shared/error-codes.ts";
import { newId } from "./db.ts";
import { FilePublication, guessMime, sanitizeName, type FileReferences } from "./files.ts";
import { isStorageFull, toStorageError } from "./storage-errors.ts";
import { ApiError, type Store } from "./store.ts";

/**
 * 영상 하나의 상한. 앱은 큰 영상을 1080p 로 줄여 올리므로(1분에 60~130MB) 8~16분 길이이고, 줄이지 않은 1080p 화면 녹화는 더 길게 들어간다.
 * 더 늘리면 휴대폰 망(10Mbps 에 1GB 가 14분)에서 끝까지 올리기 어렵고 Mac 의 디스크를 빨리 채운다.
 */
export const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
/** 요청 하나로 받는 조각. 서버의 요청 본문 상한(50MB 첨부)보다 훨씬 작아 그 상한을 올리지 않는다. */
export const VIDEO_PART_BYTES = 8 * 1024 * 1024;
export const MAX_SCENE_SHEETS = 8;
export const MAX_SCENE_SHEET_BYTES = 4 * 1024 * 1024;
/** 영상을 받은 뒤에도 남아 있어야 하는 디스크 자리. DB·백업·다른 프로그램이 쓴다. */
export const VIDEO_SPACE_RESERVE_BYTES = 2 * 1024 * 1024 * 1024;
export const VIDEO_IDLE_MS = 3_600_000;
/** 마지막 답을 받지 못한 앱이 다시 물을 수 있는 시간. */
const FINISHED_MS = 600_000;
const MAX_OPEN = 8;
/** 자리가 다 찼을 때 이만큼 소식이 없는 것부터 비운다. */
const EVICT_QUIET_MS = 120_000;

const refuse = (status: number, code: ErrorCode): ApiError => new ApiError(status, ERROR_CODES[code].ko, code);

interface Incoming {
  id: string; name: string; mime: string; size: number; offset: number; touchedAt: number;
  dir: string; file: FileHandle;
  sheets: Map<number, number>;
  /** 지금 쓰고 있는 조각. 연결이 끊긴 줄 모르는 앞 요청이 남아 있으면 새 요청이 멈추고 이어 간다. */
  writer: { stop(): void; done: Promise<void> } | null;
  finishing: Promise<Attachment> | null;
}

export interface VideoUploadOptions {
  uploadsDir: string;
  store: Store;
  references: () => FileReferences;
  /** 시험용. */
  freeBytes?: (dir: string) => number;
  now?: () => number;
}

export class VideoUploads {
  private readonly root: string;
  private readonly open = new Map<string, Incoming>();
  private readonly finished = new Map<string, { attachment: Attachment; at: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(private readonly options: VideoUploadOptions) {
    this.root = join(options.uploadsDir, ".incoming");
    // 앞 서버가 받다 만 것. 이어 받을 상태가 메모리에만 있으므로 파일만 남아도 쓸 곳이 없다.
    this.clearRoot();
  }

  async start(input: { name: string; type?: string; size: number }): Promise<VideoUploadStatus> {
    if (this.closed) throw refuse(503, "STARTING");
    const name = sanitizeName(input.name), mime = guessMime(name, input.type);
    if (!mime.startsWith("video/")) throw refuse(400, "upload_not_video");
    if (input.size > MAX_VIDEO_BYTES) throw refuse(413, "video_too_large");
    this.sweep();
    if (this.open.size >= MAX_OPEN) {
      const quiet = [...this.open.values()].filter(item => !item.finishing && this.now() - item.touchedAt >= EVICT_QUIET_MS).sort((a, b) => a.touchedAt - b.touchedAt)[0];
      if (!quiet) throw refuse(429, "upload_busy");
      await this.drop(quiet);
    }
    // 받기로 한 다른 영상이 아직 쓰지 않은 몫도 뺀다.
    const promised = [...this.open.values()].reduce((sum, item) => sum + item.size - item.offset, 0);
    if (this.freeBytes() - promised - input.size < VIDEO_SPACE_RESERVE_BYTES) throw refuse(507, "upload_no_space");
    const id = newId("vu_"), dir = join(this.root, id);
    try {
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
      if (!lstatSync(this.root).isDirectory()) throw new Error("Incoming must be a real directory");
      mkdirSync(dir, { mode: 0o700 });
      const file = await open(join(dir, "video"), "wx", 0o600);
      this.open.set(id, { id, name, mime, size: input.size, offset: 0, touchedAt: this.now(), dir, file, sheets: new Map(), writer: null, finishing: null });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw toStorageError(error, "영상 받기 준비");
    }
    this.timer ??= setInterval(() => this.sweep(), 60_000);
    this.timer.unref?.();
    return this.describe(this.open.get(id)!);
  }

  /** 어디까지 받았는지. 끊긴 앞 요청이 아직 붙잡고 있으면 멈춘 뒤에 센다. */
  async status(id: string): Promise<VideoUploadStatus> {
    const done = this.finished.get(id);
    if (done) return { id, offset: done.attachment.size, size: done.attachment.size, partBytes: VIDEO_PART_BYTES };
    return this.describe(await this.settled(id));
  }

  /** 조각 하나. 받는 대로 쓰므로, 도중에 끊겨도 그때까지 온 것은 남는다. */
  async write(id: string, offset: number, req: Request): Promise<VideoUploadStatus> {
    let item = await this.settled(id);
    // 함께 기다리던 다른 조각이 먼저 자리를 잡았으면 다시 기다린다(같은 자리에 둘이 쓰지 않는다).
    while (item.writer) item = await this.settled(id);
    if (item.finishing || offset !== item.offset) throw refuse(409, "upload_offset_mismatch");
    if (Number(req.headers.get("content-length") ?? 0) > Math.min(VIDEO_PART_BYTES, item.size - item.offset)) throw refuse(413, "upload_part_too_large");
    const reader = req.body?.getReader();
    if (!reader) throw refuse(400, "upload_part_empty");
    const stop = () => void reader.cancel().catch(() => {});
    let release!: () => void;
    item.writer = { stop, done: new Promise(resolve => { release = resolve; }) };
    req.signal.addEventListener("abort", stop, { once: true });
    const limit = Math.min(item.offset + VIDEO_PART_BYTES, item.size);
    try {
      for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try { chunk = await reader.read(); } catch { throw refuse(400, "upload_interrupted"); }
        if (chunk.done) break;
        if (item.offset + chunk.value.byteLength > limit) { stop(); throw refuse(413, "upload_part_too_large"); }
        for (let at = 0; at < chunk.value.byteLength;) {
          const { bytesWritten } = await item.file.write(chunk.value, at, chunk.value.byteLength - at, item.offset);
          if (!bytesWritten) throw new Error("Upload short write");
          at += bytesWritten;
          item.offset += bytesWritten;
        }
        item.touchedAt = this.now();
      }
      return this.describe(item);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      stop();
      item.writer = null;
      release();
      // 디스크가 찼거나 쓰지 못했다. 남은 자리를 바로 돌려준다.
      await this.drop(item);
      throw isStorageFull(error) ? refuse(507, "upload_no_space") : toStorageError(error, "영상 받기");
    } finally {
      item.writer = null;
      req.signal.removeEventListener("abort", stop);
      release();
    }
  }

  /** 앱이 영상에서 뽑은 장면 그림(JPEG). 같은 번호를 다시 보내면 바꿔 쓴다. */
  async sheet(id: string, index: number, req: Request): Promise<VideoUploadStatus> {
    if (!Number.isInteger(index) || index < 0 || index >= MAX_SCENE_SHEETS) throw refuse(400, "upload_scene_invalid");
    if (Number(req.headers.get("content-length") ?? 0) > MAX_SCENE_SHEET_BYTES) throw refuse(413, "upload_scene_invalid");
    this.require(id);
    let bytes: Uint8Array;
    try { bytes = await req.bytes(); } catch { throw refuse(400, "upload_interrupted"); }
    if (bytes.length > MAX_SCENE_SHEET_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw refuse(400, "upload_scene_invalid");
    const item = this.require(id);
    if (item.finishing) throw refuse(409, "upload_offset_mismatch");
    try { await writeFile(join(item.dir, `scene-${index}`), bytes, { mode: 0o600 }); }
    catch (error) { throw toStorageError(error, "장면 그림 저장"); }
    item.sheets.set(index, bytes.length);
    item.touchedAt = this.now();
    return this.describe(item);
  }

  /** 다 받은 영상을 첨부로 만든다. 답을 잃은 앱이 다시 불러도 같은 첨부를 준다. */
  async finish(id: string, scenes: { seconds: number; count: number } | null): Promise<Attachment> {
    const done = this.finished.get(id);
    if (done) return done.attachment;
    const item = await this.settled(id);
    if (!item.finishing && item.offset !== item.size) throw refuse(409, "upload_incomplete");
    return item.finishing ??= this.publish(item, scenes);
  }

  async cancel(id: string): Promise<void> {
    const item = this.open.get(id);
    if (item && !item.finishing) await this.drop(item);
  }

  /** 오래 소식이 없는 것을 지운다. */
  sweep(): void {
    const now = this.now();
    for (const item of this.open.values()) if (!item.finishing && now - item.touchedAt >= VIDEO_IDLE_MS) void this.drop(item);
    for (const [id, { at }] of this.finished) if (now - at >= FINISHED_MS) this.finished.delete(id);
    if (!this.open.size && !this.finished.size && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all([...this.open.values()].map(item => item.finishing ? item.finishing.catch(() => undefined) : this.drop(item)));
    this.finished.clear();
    this.clearRoot();
  }

  private async publish(item: Incoming, scenes: { seconds: number; count: number } | null): Promise<Attachment> {
    const { store, uploadsDir } = this.options;
    let publication: FilePublication | undefined;
    try {
      await item.file.sync();
      await item.file.close();
      publication = new FilePublication(uploadsDir);
      const video = publication.stageReceived(join(item.dir, "video"), item.name, item.mime, item.size);
      const sheets = [...item.sheets].sort(([a], [b]) => a - b)
        .map(([index, size], order) => publication!.stageReceived(join(item.dir, `scene-${index}`), `scenes-${order + 1}.jpg`, "image/jpeg", size));
      publication.publish();
      const attachment = store.transaction(() => {
        for (const sheet of sheets) store.createAttachment(sheet);
        return store.createAttachment(video, scenes && sheets.length ? { ...scenes, ids: sheets.map(sheet => sheet.id) } : undefined);
      });
      publication.complete();
      this.finished.set(item.id, { attachment, at: this.now() });
      return attachment;
    } catch (error) {
      try { publication?.fail(this.options.references()); } catch { /* 확실하지 않은 기록은 남긴다. */ }
      throw toStorageError(error, "영상 저장");
    } finally {
      this.open.delete(item.id);
      rmSync(item.dir, { recursive: true, force: true });
    }
  }

  private require(id: string): Incoming {
    const item = this.open.get(id);
    if (!item) throw refuse(404, "upload_expired");
    return item;
  }

  /** 앞 조각이 다 멈춘 뒤의 상태. */
  private async settled(id: string): Promise<Incoming> {
    for (;;) {
      const item = this.require(id);
      if (!item.writer) return item;
      item.writer.stop();
      await item.writer.done;
    }
  }

  private async drop(item: Incoming): Promise<void> {
    // 먼저 목록에서 뺀다: 멈추기를 기다리는 사이 새 조각이 들어오지 않는다.
    this.open.delete(item.id);
    item.writer?.stop();
    await item.writer?.done;
    await item.file.close().catch(() => undefined);
    rmSync(item.dir, { recursive: true, force: true });
  }

  private describe(item: Incoming): VideoUploadStatus {
    return { id: item.id, offset: item.offset, size: item.size, partBytes: VIDEO_PART_BYTES };
  }

  private now(): number { return this.options.now?.() ?? Date.now(); }

  private freeBytes(): number {
    if (this.options.freeBytes) return this.options.freeBytes(this.options.uploadsDir);
    try { const disk = statfsSync(this.options.uploadsDir); return Number(disk.bavail) * Number(disk.bsize); }
    catch { return Infinity; } // 알 수 없으면 받아 보고, 쓰지 못하면 그때 멈춘다.
  }

  private clearRoot(): void {
    try { rmSync(this.root, { recursive: true, force: true }); }
    catch (error) { console.warn("[uploads] 받다 만 영상을 지우지 못했습니다:", (error as Error).message); }
  }
}
