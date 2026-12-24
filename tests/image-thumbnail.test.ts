import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { imageLongSide, imageThumbnail } from "../server/files.ts";
import { startServer } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { Store } from "../server/store.ts";

// 목록의 작은 그림(`/files/<id>/<이름>?w=320`): 줄인 그림을 주고, 줄일 수 없으면 언제나 원본을 준다.

const cleanups: (() => unknown)[] = [];
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
  return out;
}
/** 압축해도 줄지 않는 그림. */
function png(width: number, height: number): Buffer {
  const row = 1 + width * 3, raw = Buffer.alloc(row * height);
  let seed = 7;
  for (let i = 0; i < raw.length; i++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; raw[i] = i % row === 0 ? 0 : seed & 255; }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const size = (bytes: Uint8Array) => { const b = Buffer.from(bytes); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

async function serve() {
  if (!process.env.IAMCEO_TEST || !process.env.IAMCEO_HOME) throw new Error("Use bash scripts/check.sh server");
  const home = realpathSync(mkdtempSync(join(process.env.IAMCEO_HOME, "thumb-")));
  const env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), db = openDb(config.dbPath), store = new Store(db, new Bus());
  cleanups.push(() => db.close());
  const orch = new Proxy({}, { get: (_target, key) => key === "runtimeInfo" || key === "engineStatus" ? undefined : () => { throw new Error(`unexpected orchestrator call (${String(key)})`); } }) as OrchestratorApi;
  const server = await startServer({ config, store, bus: new Bus(), orch, daemon: () => ({ ready: true, buildId: "test", version: "test" }) });
  cleanups.push(() => server.stop());
  const add = (id: string, name: string, mime: string, bytes: Uint8Array) => {
    const folder = join(config.uploadsDir, id), path = join(folder, name);
    mkdirSync(folder, { recursive: true }); writeFileSync(path, bytes);
    return store.createAttachment({ id, name, mime, size: bytes.length, path });
  };
  const get = (path: string, code = "code") => fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { Authorization: `Bearer ${code}` } });
  return { add, get };
}
const body = async (response: Response) => new Uint8Array(await response.arrayBuffer());
const leftovers = () => readdirSync(tmpdir()).filter(name => name.startsWith("iamceo-thumb-"));

describe("줄인 그림", () => {
  test.skipIf(process.platform !== "darwin")("?w=320 은 긴 변이 320 인 그림을 준다. 주소에 w 가 없으면 원본 그대로다", async () => {
    const t = await serve(), original = png(800, 400), before = leftovers();
    const picture = t.add("a_1", "화면 갈무리.png", "image/png", original);
    const small = await t.get(`${picture.url}?w=320`), bytes = await body(small);
    expect(small.status).toBe(200);
    expect(size(bytes)).toEqual([320, 160]);
    expect(bytes.length).toBeLessThan(original.length / 3);
    const full = await t.get(picture.url);
    expect(Buffer.from(await body(full)).equals(original)).toBe(true);
    // 크기 말고는 같은 답이다.
    const rest = (r: Response) => [...r.headers].filter(([key]) => !["content-length", "date"].includes(key));
    expect(rest(small)).toEqual(rest(full));
    expect(leftovers().filter(name => !before.includes(name))).toEqual([]);
  });

  test("정해 둔 폭이 아니거나, 작거나, 그림이 아니거나, 깨진 것은 원본을 준다", async () => {
    const t = await serve(), original = png(800, 400);
    const picture = t.add("a_1", "a.png", "image/png", original);
    for (const w of ["321", "0", "-1", "9999", "abc", "320;x", ""]) expect(Buffer.from(await body(await t.get(`${picture.url}?w=${w}`))).equals(original)).toBe(true);
    const tiny = png(20, 20), broken = Buffer.concat([Buffer.from("not a picture"), Buffer.alloc(200 * 1024, 65)]);
    for (const [id, name, mime, bytes] of [["a_2", "b.png", "image/png", tiny], ["a_3", "c.png", "image/png", broken], ["a_4", "d.txt", "text/plain", broken]] as const) {
      const response = await t.get(`${t.add(id, name, mime, bytes).url}?w=320`);
      expect(response.status).toBe(200);
      expect(Buffer.from(await body(response)).equals(bytes)).toBe(true);
    }
  });

  test.skipIf(process.platform !== "darwin")("이미 그 폭보다 작은 그림은 용량이 커도 키우지 않고 원본을 준다", async () => {
    const t = await serve(), folder = mkdtempSync(join(process.env.IAMCEO_HOME!, "thumb-")), source = join(folder, "a.png"), photo = join(folder, "a.jpg");
    const original = png(500, 300);
    writeFileSync(source, original);
    expect(await Bun.spawn(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "100", source, "--out", photo], { stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
    const jpeg = readFileSync(photo);
    expect(jpeg.length).toBeGreaterThan(100 * 1024);
    expect([imageLongSide(source), imageLongSide(photo)]).toEqual([500, 500]);
    for (const [id, name, mime, bytes] of [["a_1", "a.png", "image/png", original], ["a_2", "a.jpg", "image/jpeg", jpeg]] as const) {
      const url = t.add(id, name, mime, bytes).url;
      expect(Buffer.from(await body(await t.get(`${url}?w=960`))).equals(bytes)).toBe(true);
      // 그보다 좁게 물으면 줄인다.
      expect((await body(await t.get(`${url}?w=320`))).length).toBeLessThan(bytes.length);
    }
  });

  test("접속 코드와 이름이 맞아야 하는 것은 원본과 같다", async () => {
    const t = await serve(), picture = t.add("a_1", "a.png", "image/png", png(800, 400));
    expect((await t.get(`${picture.url}?w=320`, "wrong")).status).toBe(401);
    expect((await t.get("/files/a_1/other.png?w=320")).status).toBe(404);
  });

  test.skipIf(process.platform !== "darwin")("한꺼번에 여럿을 물어도 모두 받고, 원본 파일은 그대로다", async () => {
    const folder = mkdtempSync(join(process.env.IAMCEO_HOME!, "thumb-")), path = join(folder, "a.png"), original = png(800, 400);
    writeFileSync(path, original);
    const all = await Promise.all(Array.from({ length: 7 }, () => imageThumbnail(path, "image/png", 320)));
    expect(all.map(bytes => bytes && size(bytes))).toEqual(Array.from({ length: 7 }, () => [320, 160]));
    expect(readFileSync(path).equals(original)).toBe(true);
    expect(readdirSync(folder)).toEqual(["a.png"]);
  });
});
