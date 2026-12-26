// IAMCEO 브라우저의 본체를 받고 바꾸는 길(server/site-browser/install.ts). 127.0.0.1 의 가짜 서버에서만 받고 진짜 브라우저는 켜지 않는다.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP, BrowserInstall, BUNDLE_ID, crc32c, crcText, higher, INSTALL_LIMITS, VERSIONS_URL, zipUrlOf, type InstallOptions } from "../server/site-browser/install.ts";
import type { BrowserProblem } from "../server/site-login/port.ts";

setDefaultTimeout(20_000);
const DAY = 86_400_000, V1 = "159.0.8154.112", V2 = "160.0.8200.10";
const zipOf = (version: string) => Buffer.from(`가짜 zip ${version} `.repeat(20_000));
const crcOf = (body: Buffer) => `crc32c=${crcText(crc32c(body))}`, md5Of = (body: Buffer) => `md5=${createHash("md5").update(body).digest("base64")}`;
/** 구글처럼 두 줄로 준다. Bun 의 fetch 는 그중 하나만 남긴다. */
const hashOf = (body: Buffer) => [crcOf(body), md5Of(body)];
const cleanup: (() => void)[] = [];
afterEach(() => { for (const work of cleanup.splice(0)) work(); });

/** 받는 요청의 답. 안 적은 것은 보통대로. send 만큼만 주고 then 대로 끊거나 멈춘다. */
interface Reply { status?: number; headers?: Record<string, string | string[]>; send?: number; then?: "cut" | "stall" | "end" }
function setup(more: Partial<InstallOptions> = {}, home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-install-")))) {
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const s = { version: V1 as string, asked: 0, pulled: [] as (string | null)[], now: 1_800_000_000_000, free: 10 * 1024 ** 3, settled: [] as (BrowserProblem | null)[], tried: [] as string[], tryRun: "ok" as "ok" | "crashed" | "failed", created: 0,
    /** 받는 요청의 답을 바꾼다. */
    reply: null as null | ((body: Buffer) => Reply) };
  const server = createServer((req, res) => {
    if (req.url === "/versions") { s.asked++; res.setHeader("content-type", "application/json"); return void res.end(JSON.stringify({ channels: { Stable: { version: s.version, downloads: { chrome: [{ platform: "mac-arm64", url: "https://evil.example.com/x.zip" }] } } } })); }
    const range = req.headers.range ?? null, from = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0, body = zipOf(req.url!.slice(1));
    s.pulled.push(range);
    const { status = range ? 206 : 200, headers = {}, send = body.length, then = "end" }: Reply = s.reply?.(body) ?? {};
    res.writeHead(status, { "content-length": body.length - from, "x-goog-hash": hashOf(body), "x-goog-generation": "1", ...(range ? { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` } : {}), ...headers });
    if (send >= body.length) return void res.end(body.subarray(from));
    res.write(body.subarray(from, from + send), () => { if (then === "cut") setTimeout(() => req.socket.destroy(), 20); }); // res.destroy() 는 Bun 에서 몸 끝에 머리글 조각을 덧붙이기도 한다
  });
  server.listen(0, "127.0.0.1");
  cleanup.push(() => { server.closeAllConnections(); server.close(); });
  const dir = join(home, "browser"), base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const options: InstallOptions = {
    dir, versionsUrl: `${base}/versions`, zipUrl: version => `${base}/${version}`, platform: () => "mac-arm64", macos: () => "15.0", now: () => s.now, freeBytes: async () => s.free, created: () => { s.created++; },
    unpack: async (zip, to) => { const version = readFileSync(zip, "utf8").split(" ")[2]!, app = join(to, "chrome-mac-arm64", APP, "Contents/MacOS"); mkdirSync(app, { recursive: true }); writeFileSync(join(app, APP.slice(0, -4)), version); return true; },
    plist: (app, key) => key === "CFBundleIdentifier" ? BUNDLE_ID : key === "CFBundleShortVersionString" ? readFileSync(join(app, "Contents/MacOS", APP.slice(0, -4)), "utf8") : "12.0",
    tryRun: async (_bin, version) => { s.tried.push(version); return s.tryRun; }, settled: problem => { s.settled.push(problem); }, limits: { stallMs: 2_000, retryMs: [5, 5], againMs: 1_000 }, ...more,
  };
  const make = () => { const install = new BrowserInstall(options); cleanup.push(() => install.stop()); return install; };
  return { s, dir, home, make, install: make(), base };
}
const get = async (t: ReturnType<typeof setup>, install = t.install) => { install.prepare(); await install.idle(); return install.current()?.version ?? null; };

test("crc32c 와 버전 견주기, 받는 곳은 구글의 두 호스트뿐이다", () => {
  expect(crc32c(Buffer.from("123456789"))).toBe(0xe3069283);
  expect(crc32c(Buffer.from("56789"), crc32c(Buffer.from("1234")))).toBe(0xe3069283);
  expect([higher("160.0.0.0", "159.9.9.9"), higher("159.0.10.0", "159.0.9.9"), higher(V1, V1)]).toEqual([true, true, false]);
  expect(new URL(VERSIONS_URL).origin).toBe("https://googlechromelabs.github.io"); expect(new URL(zipUrlOf(V1, "mac-x64")).origin).toBe("https://storage.googleapis.com");
});

test("만들기만 해서는 아무것도 묻지 않고, 처음 필요할 때 한 번만 받아 켜 본 뒤 제자리에 놓는다", async () => {
  const t = setup();
  t.install.boot(); await Bun.sleep(30);
  expect([t.s.asked, existsSync(t.dir)]).toEqual([0, false]);
  expect(t.install.prepare()).toEqual({ ready: false }); expect(t.install.prepare()).toMatchObject({ ready: false });
  expect(await t.install.settle(10_000)).toEqual({ ready: true });
  expect([t.s.asked, t.s.pulled.length, t.s.tried, t.s.settled, t.s.created]).toEqual([1, 1, [V1], [null], 1]);
  expect(t.install.current()).toMatchObject({ version: V1, root: join(t.dir, "app", V1, APP) });
  expect(statSync(t.dir).mode & 0o777).toBe(0o700);
  // 반쯤 받은 것과 푼 것은 남지 않는다.
  expect(readdirSync(join(t.dir, "fetch"))).toEqual([]);
  // 답에 적힌 이상한 주소는 쓰지 않는다: 받은 곳은 버전으로 만든 주소뿐이다(그렇지 않으면 위에서 실패한다).
  expect(t.make().prepare()).toEqual({ ready: true });
});

test("끊기면 이어 받고, 그사이 다른 파일이 되었으면 처음부터 받는다", async () => {
  const cut = { send: 100_000, then: "cut" } as const;
  const t = setup(); let n = 0;
  t.s.reply = () => n++ ? {} : cut;
  expect(await get(t)).toBe(V1);
  expect(t.s.pulled[0]).toBeNull(); expect(t.s.pulled.at(-1)).toMatch(/^bytes=[1-9]\d*-$/);

  const u = setup(); n = 0;
  u.s.reply = () => n++ ? {} : { ...cut, headers: { "x-goog-hash": "crc32c=AAAAAA==" } };
  expect(await get(u)).toBe(V1);
  expect(u.s.pulled.at(-1)).toBeNull();
  // 길이가 같아도 판 번호가 다르면 다른 파일이다.
  const w = setup(); n = 0;
  w.s.reply = () => n++ ? { headers: { "x-goog-generation": "2" } } : cut;
  expect(await get(w)).toBe(V1);
  expect(w.s.pulled.at(-1)).toBeNull();
  // 이어 받을 때는 다른 해시만 남을 수 있다.
  const x = setup(); n = 0;
  x.s.reply = body => ({ ...(n++ ? {} : cut), headers: { "x-goog-hash": n === 1 ? md5Of(body) : crcOf(body) } });
  expect(await get(x)).toBe(V1); expect(x.s.pulled.at(-1)).toMatch(/^bytes=/);
});

test("해시나 길이가 다르거나, 다른 곳으로 돌리거나, 멈추면 넣지 않고 까닭을 준다", async () => {
  const cases: [string, Reply][] = [
    ["해시가 다름", { headers: { "x-goog-hash": "crc32c=AAAAAA==" } }], ["해시가 없음", { headers: { "x-goog-hash": "" } }],
    ["리다이렉트", { status: 302, headers: { location: "https://evil.example.com/x.zip" } }], ["멈춤", { send: 1_000, then: "stall" }],
  ];
  for (const [name, reply] of cases) {
    const t = setup({ limits: { stallMs: 600, retryMs: [5], againMs: 1_000 } });
    t.s.reply = () => reply;
    expect(await get(t), name).toBeNull();
    expect(t.s.settled, name).toEqual(["no_internet"]);
    expect(t.install.prepare(), name).toEqual({ ready: false, problem: "no_internet" });
    // 조금 지나면 저절로 다시 받는다.
    t.s.reply = null; t.s.now += 2_000;
    expect(await get(t), name).toBe(V1);
  }
  for (const only of [crcOf, md5Of]) { const one = setup(); one.s.reply = body => ({ headers: { "x-goog-hash": only(body) } }); expect(await get(one)).toBe(V1); }
  const wrong = setup(); wrong.s.reply = () => ({ headers: { "x-goog-hash": "md5=AAAAAAAAAAAAAAAAAAAAAA==" } }); expect(await get(wrong)).toBeNull();
  const odd = setup(); odd.s.version = "../../나쁨";
  expect(await get(odd)).toBeNull(); expect(odd.s.pulled).toHaveLength(0);
});

test("빈 공간이 3GB 아래면 받지 않고, 켜자 죽은 판은 다시 받지 않는다", async () => {
  const t = setup(); t.s.free = INSTALL_LIMITS.freeBytes - 1;
  expect(await get(t)).toBeNull(); expect([t.s.settled, t.s.pulled.length]).toEqual([["no_space"], 0]);
  const bad = setup(); bad.s.tryRun = "crashed";
  expect(await get(bad)).toBeNull(); expect(bad.install.prepare()).toEqual({ ready: false, problem: "browser_failed" });
  bad.s.now += 2_000; expect(await get(bad)).toBeNull(); expect(bad.s.pulled).toHaveLength(1);
  bad.s.now += 2_000; bad.s.version = V2; bad.s.tryRun = "ok"; expect(await get(bad)).toBe(V2);
});

test("하루에 한 번만 새 판을 보고 뒤에서 받으며, 켜져 있는 것은 그대로 쓰고 다음에 켤 때 바꾼다", async () => {
  const t = setup(); await get(t);
  t.install.launched(V1); await t.install.idle(); expect(t.s.asked).toBe(1);
  t.s.version = V2; t.s.now += DAY + 1;
  t.install.launched(V1);
  expect(t.install.prepare(true)).toEqual({ ready: true }); expect(t.install.prepare()).toEqual({ ready: true });
  await t.install.idle();
  // 켜져 있는 옛 판의 폴더는 아직 지우지 않는다.
  expect(t.install.current()!.version).toBe(V2); expect(readdirSync(join(t.dir, "app")).sort()).toEqual([V1, V2]);
  t.install.launched(V2); expect(readdirSync(join(t.dir, "app"))).toEqual([V2]);
  // 낮은 판으로는 돌아가지 않는다.
  t.s.version = V1; t.s.now += DAY + 1; t.install.launched(V2); await t.install.idle(); expect(t.install.current()!.version).toBe(V2);
});

test("14일 넘게 못 바꿨으면 켜기 전에 바꾸고, 인터넷이 안 되면 있는 것으로 켠다", async () => {
  const t = setup(); await get(t);
  t.s.version = V2; t.s.now += 15 * DAY; t.s.reply = () => ({ status: 503 });
  expect(t.install.prepare(true)).toEqual({ ready: true });
  expect(t.install.prepare()).toEqual({ ready: false, updating: true });
  expect(await t.install.settle(10_000)).toEqual({ ready: true }); expect(t.install.current()!.version).toBe(V1);
  expect(t.s.settled.at(-1)).toBeNull();
  t.s.now += 14 * DAY + 3_600_001; t.s.reply = null;
  expect(t.install.prepare()).toMatchObject({ updating: true }); await t.install.idle(); expect(t.install.current()!.version).toBe(V2);
});

test("받다 서버가 다시 켜져도, 기다리는 이가 있으면 이어 받고 누구를 깨울지 안다", async () => {
  const t = setup(); t.s.reply = () => ({ send: 50_000, then: "stall" });
  t.install.prepare(); t.install.wait("m1", "r1"); t.install.wait("m1", "r1"); t.install.wait("m2"); t.install.wait("m1", "r2");
  for (const until = Date.now() + 5_000; !existsSync(join(t.dir, "fetch", `${V1}.zip.part`)) && Date.now() < until;) await Bun.sleep(10);
  await Bun.sleep(50); t.install.stop(); await t.install.idle();
  expect(t.s.settled).toEqual([]);
  t.s.reply = null;
  const next = t.make(); next.boot(); await next.idle();
  expect(next.current()!.version).toBe(V1); expect(next.takeWaiting()).toEqual([{ memberId: "m1", turns: ["r1", "r2"] }, { memberId: "m2", turns: [] }]); expect(next.waiting).toEqual([]);
  const last = t.make(); expect(last.waiting).toEqual([]); last.wait("m1"); expect(last.takeWaiting()).toEqual([{ memberId: "m1", turns: [] }]);
});

test("IAMCEO_BROWSER_PATH 면 아무 데도 묻지 않고, 대표의 Chrome 이나 앱이 아닌 것은 거절한다", async () => {
  const bin = (home: string) => { const path = join(home, "X.app/Contents/MacOS/X"); mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, ""); return path; };
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-install-"))), path = bin(home);
  for (const [id, ok] of [[BUNDLE_ID, true], ["org.chromium.Chromium", true], ["com.google.Chrome", false], ["com.microsoft.edgemac", false]] as const) {
    const t = setup({ explicit: path, plist: (_a, key) => key === "CFBundleIdentifier" ? id : V1 }, home);
    expect(t.install.prepare(), id).toEqual(ok ? { ready: true } : { ready: false, problem: "browser_failed" });
    expect(t.install.current(), id).toEqual(ok ? { bin: path, root: join(home, "X.app"), version: V1 } : null);
    t.install.launched(V1); await t.install.idle(); expect(t.s.asked).toBe(0);
  }
  const gone = setup({ explicit: "/bin/ls" }); expect(gone.install.prepare()).toMatchObject({ problem: "browser_failed" });
});
