// 0.4.0: 알림에 보일 비서 글의 앞부분(server/push/preview.ts). 무엇을 보이고 무엇을 보이지 않는지, 확장의 좁은 열쇠가 어디까지 여는지.
import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { Bus } from "../server/bus.ts";
import { loadConfig, updateConfigFile } from "../server/config.ts";
import { openDb } from "../server/db.ts";
import { startServer } from "../server/http.ts";
import type { OrchestratorApi } from "../server/orchestrator-api.ts";
import { buildAPNsPayload } from "../server/push/apns.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { plainMarkdown, PREVIEW_CHARS, previewText, secretaryPreview } from "../server/push/preview.ts";
import { PushStore } from "../server/push/store.ts";
import { Store, type NewMessage } from "../server/store.ts";
import { DEFAULT_PUSH_BUNDLE_ID } from "../shared/push.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";
import { secretaryOn } from "./secretary-fixture.ts";

const code = "notice-preview-fixture-code";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });
const newKey = () => randomBytes(32).toString("base64url");

describe("앞부분 글", () => {
  test("마크다운 기호, 코드 덩어리, 표, 주소의 꼬리는 빼고 읽는 말만 남긴다", () => {
    expect(plainMarkdown("## 끝냈어요\n\n**로그인** 화면을 *조금* 고쳤고 `main`에 넣었어요.\n\n```sh\nrm -rf build\n```\n- [x] 하나\n- 둘\n\n| 표 | 값 |\n|---|---|\n| a | b |\n---\n> 자세한 것은 [여기](https://example.com/a?b=c)"))
      .toBe("끝냈어요 로그인 화면을 조금 고쳤고 main에 넣었어요. · 하나 · 둘 자세한 것은 여기");
    expect(plainMarkdown("https://example.com/path?key=1 을 보세요. snake_case_name 과 3 * 4 * 5 는 그대로")).toBe("example.com 을 보세요. snake_case_name 과 3 * 4 * 5 는 그대로");
    expect(plainMarkdown("앞\n```\n닫지 않은 코드")).toBe("앞");
    expect(plainMarkdown("https://me:pw@example.com/x")).toBe("example.com");
  });

  test("제목과 본문을 잇고 글자 수에서 자른다. 이모지를 가르지 않는다", () => {
    expect(previewText("", "안녕하세요.")).toBe("안녕하세요.");
    expect(previewText("로그인을 고쳤어요", "이제 두 번 묻지 않아요.")).toBe("로그인을 고쳤어요\n이제 두 번 묻지 않아요.");
    expect(previewText("로그인을 고쳤어요", "로그인을 고쳤어요. 끝.")).toBe("로그인을 고쳤어요. 끝.");
    const long = previewText("", "가나다라 ".repeat(100))!;
    expect(long).toEndWith("가나다라…");
    expect([...long].length).toBeLessThanOrEqual(PREVIEW_CHARS);
    const family = "👨‍👩‍👧‍👦", cut = previewText("", family.repeat(400))!;
    expect(cut).toBe(family.repeat(PREVIEW_CHARS - 1) + "…");
    expect(previewText("", "```\ncode\n```")).toBeNull();
  });

  test("비밀 값이나 결재를 말하는 글은 통째로 보이지 않는다. 뒤쪽에 있거나 꾸밈표가 갈라도 같다", () => {
    for (const text of ["비밀번호는 sunflower1! 이에요", "**비밀번호**: `sunflower1!`", `${"길게 쓴 글. ".repeat(40)}\n비번은 qwer1234!`, "열쇠는 sk-ant-api03-" + "a".repeat(80),
      "결재 하나가 올라왔어요", "이 명령을 승인해 주세요", "Needs your approval", "The decision is open", "비밀\u200b번호는 sunflower1! 이에요", "결\u200d재가 올라왔어요"]) expect(previewText("", text)).toBeNull();
  });

  test("자모가 풀린 한글(NFD)도 똑같이 막고, 보일 글은 모아서 준다", () => {
    for (const text of ["결재가 올라왔어요", "이 명령을 승인해 주세요", "비밀번호는 sunflower1! 이에요", "접속 코드는 Kq7mZp2xTr9w 예요"]) {
      expect(previewText("", text.normalize("NFD"))).toBeNull();
      expect(previewText(text.normalize("NFD"), "")).toBeNull();
    }
    expect(previewText("", "겨\u200b\u11af재가 올라왔어요")).toBeNull();
    expect(previewText("", "로그인을 고쳤어요".normalize("NFD"))).toBe("로그인을 고쳤어요");
  });

  test("이 서버의 접속 코드는 이름을 말하든 값만 적든 보이지 않는다", () => {
    for (const text of ["접속 코드는 Kq7mZp2xTr9w 예요", "접속 코드: 4f9c1e77ab20cd31", "**접속코드** `Kq7mZp2xTr9w`", "Access code is Kq7mZp2xTr9w", "access_code=Kq7mZp2xTr9w", "Kq7mZp2xTr9w가 새 접속 코드예요", "접속 코드는 sunflower예요"]) {
      expect(previewText("", text)).toBeNull();
    }
    const now = "KqmZpxTrwabcdefg";
    for (const text of [`앱에 ${now} 를 넣어 주세요`, `앱에 Kqm**Zpx**Trwabcdefg 를 넣어 주세요`, `앱에 KqmZ pxTr wabc defg 를 넣어 주세요`, `${"길게 쓴 글. ".repeat(40)}\n${now}`]) {
      expect(previewText("", text)).not.toBeNull();
      expect(previewText("", text, now)).toBeNull();
    }
    expect(previewText(now, "이 값을 넣으세요", now)).toBeNull();
    // 값을 말하지 않는 글은 보인다.
    for (const text of ["접속 코드를 바꿨어요. 앱을 다시 연결해 주세요.", "접속 코드 화면을 고쳤어요."]) expect(previewText("", text, now)).toBe(text);
  });
});

async function room() {
  const t = await secretaryOn();
  const say = (extra: Partial<NewMessage> = {}, memberId = t.secretary.id) =>
    t.store.createMessage({ projectId: t.project.id, memberId, who: t.store.requireMember(memberId).name, kind: "답변", title: "", body: "로그인 화면을 고쳤어요.", ...extra });
  return { ...t, say, read: (id: string) => secretaryPreview(t.store, id, code) };
}

describe("보여도 되는 글", () => {
  test("비서가 대표 대화에 쓴 글만. PM 글·시스템 글·내 글·없는 글은 아니다", async () => {
    const t = await room();
    expect(t.read(t.say().id)).toBe("로그인 화면을 고쳤어요.");
    expect(t.read(t.say({ kind: "완료", title: "끝냈어요" }).id)).toBe("끝냈어요\n로그인 화면을 고쳤어요.");
    expect(t.read(t.say({}, t.pm.id).id)).toBeNull();
    expect(t.read(t.say({ kind: "시스템" }).id)).toBeNull();
    expect(t.read("msg_none")).toBeNull();
    const mine = t.store.createMessage({ projectId: t.project.id, memberId: null, who: "나", kind: "지시", title: "", body: "내 글", mine: true });
    expect(t.read(mine.id)).toBeNull();
  });

  test("대표가 그 뒤에 글을 썼거나 글을 지웠으면 보이지 않는다", async () => {
    const t = await room();
    const said = t.say();
    t.store.createMessage({ projectId: t.project.id, memberId: null, who: "나", kind: "지시", title: "", body: "봤어요", mine: true });
    expect(t.read(said.id)).toBeNull();
    const next = t.say();
    expect(t.read(next.id)).not.toBeNull();
    t.store.db.query("DELETE FROM messages WHERE id=?").run(next.id);
    expect(t.read(next.id)).toBeNull();
  });

  test("결재를 단 글, 결재가 열려 있는 동안의 글, 막 답한 뒤의 글은 보이지 않는다", async () => {
    const t = await room();
    const decision = t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: "PM", title: "글씨 크기", options: [] });
    // 비서가 여러 건을 한 번에 전하면 글에 카드가 이어지지 않고, 말에도 '결재'가 없을 수 있다.
    const loose = t.say({ body: "글씨를 14로 할지 16으로 할지 골라 주세요." }), tied = t.say({ decisionId: decision.id });
    expect([t.read(loose.id), t.read(tied.id)]).toEqual([null, null]);
    const at = Date.parse(tied.at), iso = (ms: number) => new Date(ms).toISOString();
    const answered = (ms: number) => t.store.db.query("UPDATE decisions SET status='answered',answered_at=?,updated_at=?,created_at=? WHERE id=?").run(iso(ms), iso(ms), iso(at - 3_600_000), decision.id);
    answered(at + 1_000);
    expect([t.read(loose.id), t.read(tied.id)]).toEqual([null, null]);
    answered(at - 5 * 60_000);
    expect(t.read(loose.id)).toBeNull();
    answered(at - 30 * 60_000);
    expect([t.read(loose.id), t.read(tied.id)]).toEqual(["글씨를 14로 할지 16으로 할지 골라 주세요.", null]);
  });

  test("카드로 올리지 못한 승인 창을 터미널에서 기다리는 팀원이 있으면 보이지 않는다", async () => {
    const t = await room(), said = t.say({ body: "PM이 rm -rf build 명령을 실행해도 되는지 묻고 있어요. 터미널에서 골라 주세요." });
    for (const blockedReason of ["permission", "selection"] as const) {
      t.store.patchMember(t.pm.id, { status: "blocked", blockedReason });
      expect(t.read(said.id)).toBeNull();
    }
    // 승인 창이 아닌 막힘은 상관없다.
    t.store.patchMember(t.pm.id, { status: "blocked", blockedReason: "setup" });
    expect(t.read(said.id)).not.toBeNull();
    t.store.patchMember(t.pm.id, { status: "idle", blockedReason: null });
    expect(t.read(said.id)).not.toBeNull();
  });

  test("보관한 프로젝트와 명부에서 빠진 비서의 글은 보이지 않는다", async () => {
    const t = await room(), said = t.say();
    t.store.db.query("UPDATE projects SET archived=1 WHERE id=?").run(t.project.id);
    expect(t.read(said.id)).toBeNull();
    t.store.db.query("UPDATE projects SET archived=0 WHERE id=?").run(t.project.id);
    t.store.db.query("UPDATE members SET kind='worker' WHERE id=?").run(t.secretary.id);
    expect(t.read(said.id)).toBeNull();
  });
});

async function served() {
  const runtime = createIsolatedRuntime();
  const env = { IAMCEO_HOME: runtime.paths.iamceoHome, IAMCEO_PORT: "0" };
  updateConfigFile({ accessCode: code, hosts: ["127.0.0.1"] }, env);
  const config = loadConfig(env), db = openDb(config.dbPath), bus = new Bus();
  let now = Date.now();
  const providers = () => [{ environment: "production" as const, bundleId: DEFAULT_PUSH_BUNDLE_ID, state: "ready" as const, lastError: null }];
  const push = new PushStore(db, { now: () => now, providers }), store = new Store(db, bus, new PushEventRecorder(push));
  const orch = new Proxy({}, { get: (_target, key) => key === "siteLogins" ? undefined : () => { throw new Error(`Unexpected orchestrator call: ${String(key)}`); } }) as OrchestratorApi;
  const ctx = { config, store, bus, orch, push: { store: push, providers } };
  let server = await startServer(ctx);
  while (server.port === 7878) { await server.stop(); server = await startServer(ctx); }
  cleanup.push(async () => { await server.stop(); db.close(); await runtime.stop(); });
  const project = store.createProject({ name: "가게", cwd: "/fixture" });
  const secretary = store.createMember({ projectId: project.id, handle: "secretary", name: "비서", kind: "secretary", origin: "manual" });
  const call = async (method: string, path: string, token: string = code, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, cache: response.headers.get("cache-control") };
  };
  const phone = (token = randomUUID().replaceAll("-", "")) => {
    const saved = push.registerDevice(randomUUID(), { expectedRevision: null, platform: "ios", bundleId: DEFAULT_PUSH_BUNDLE_ID, environment: "production", deviceToken: token, authorization: "authorized" });
    return push.patchDevice(saved.id, { expectedRevision: saved.revision, enabled: true });
  };
  const say = (body = "로그인 화면을 고쳤어요.") => {
    const message = store.createMessage({ projectId: project.id, memberId: secretary.id, who: "비서", kind: "답변", title: "", body });
    return { message, event: push.listEvents().at(-1)! };
  };
  const allow = async (id: string, key: string, token: string = code) => { expect(await call("PUT", `/api/push/devices/${id}/preview`, token, { key })).toMatchObject({ status: 200, body: { ok: true } }); return `nk1.${id}.${key}`; };
  return { config, db, push, store, project, call, phone, say, allow, advance: (ms: number) => { now += ms; } };
}

describe("확장의 좁은 열쇠", () => {
  test("켠 기기는 자기에게 온 알림의 앞부분만 읽는다. 푸시에는 글이 실리지 않는다", async () => {
    const f = await served(), device = f.phone(), other = f.phone();
    const token = await f.allow(device.id, newKey()), { event, message } = f.say();
    expect(await f.call("GET", `/api/push/preview/${event.id}`, token)).toEqual({ status: 200, body: { text: "로그인 화면을 고쳤어요." }, cache: "no-store" });
    expect(JSON.stringify(buildAPNsPayload({ ...event, eventId: event.id, serverId: f.push.serverId, deliveryId: randomUUID(), deviceToken: "ab", environment: "production" }))).not.toContain("로그인");
    // 뒤에 등록한 기기는 그 알림을 받지 않았다.
    const late = f.phone(), lateToken = await f.allow(late.id, newKey());
    expect((await f.call("GET", `/api/push/preview/${event.id}`, lateToken)).status).toBe(204);
    expect((await f.call("GET", `/api/push/preview/${randomUUID()}`, token)).status).toBe(204);
    expect((await f.call("GET", `/api/push/preview/${message.id}`, token)).status).toBe(204);
    // 켜지 않은 기기, 남의 열쇠, 접속 코드로는 열리지 않는다.
    for (const wrong of [`nk1.${other.id}.${newKey()}`, `nk1.${other.id}.${token.split(".")[2]}`, `nk1.${device.id}.${newKey()}`, code, "nk1..", ""]) {
      expect((await f.call("GET", `/api/push/preview/${event.id}`, wrong)).status).toBe(401);
    }
    f.advance(3_600_001);
    expect((await f.call("GET", `/api/push/preview/${event.id}`, token)).status).toBe(204);
  });

  test("그 열쇠로 다른 길은 하나도 열리지 않는다", async () => {
    const f = await served(), device = f.phone(), token = await f.allow(device.id, newKey()), { message, event } = f.say();
    for (const [method, path] of [["GET", "/api/bootstrap"], ["GET", "/api/capabilities"], ["GET", `/api/projects/${f.project.id}/state`], ["GET", `/api/messages/${message.id}`], ["GET", `/api/messages/${message.id}/preview`],
      ["GET", "/api/push/devices"], ["GET", `/api/push/events/${event.id}/target`], ["DELETE", `/api/push/devices/${device.id}/preview`], ["GET", "/api/glance"]] as const) {
      expect((await f.call(method, path, token)).status).toBe(401);
    }
    expect((await f.call("POST", `/api/push/preview/${event.id}`, token)).status).toBe(405);
  });

  test("결재 알림에는 앞부분이 없다", async () => {
    const f = await served(), device = f.phone(), token = await f.allow(device.id, newKey());
    const decision = f.store.createDecision({ projectId: f.project.id, memberId: null, who: "PM", title: "글씨 크기", options: [] });
    const event = f.push.listEvents().find(one => one.kind === "decision")!;
    expect((await f.call("GET", `/api/push/preview/${event.id}`, token)).status).toBe(204);
    expect(decision.status).toBe("open");
    expect((await f.call("GET", `/api/push/preview/${f.say().event.id}`, token)).status).toBe(204);
  });

  test("끄기, 알림 해지, 접속 코드 바꾸기, 기기 끊기 뒤에는 읽지 못한다. 다시 켜면 읽는다", async () => {
    const f = await served(), device = f.phone(), key = newKey(), { event } = f.say();
    const token = await f.allow(device.id, key), status = async () => (await f.call("GET", `/api/push/preview/${event.id}`, token)).status;
    expect(await status()).toBe(200);
    expect((await f.call("DELETE", `/api/push/devices/${device.id}/preview`)).body).toEqual({ ok: true });
    expect(await status()).toBe(401);
    await f.allow(device.id, key);
    expect(await status()).toBe(200);
    // 공용 접속 코드로 맡긴 열쇠는 코드가 바뀌면 못 쓴다.
    f.config.accessCode = "changed-fixture-code";
    expect(await status()).toBe(401);
    // 기기 열쇠로 맡긴 열쇠는 코드와 상관없고, 그 기기를 끊으면 못 쓴다.
    const { DeviceKeys } = await import("../server/devices.ts");
    const keys = new DeviceKeys(f.db), issued = keys.issue({ name: "시험 폰", address: null, platform: "ios" })!;
    await f.allow(device.id, key, issued.key);
    f.config.accessCode = "changed-again-code";
    expect(await status()).toBe(200);
    keys.revoke(issued.id, null);
    expect(await status()).toBe(401);
    await f.allow(device.id, key, f.config.accessCode);
    expect(await status()).toBe(200);
    f.push.revokeDevice(device.id, f.push.requireDevice(device.id).revision);
    expect(await status()).toBe(401);
    expect((await f.call("PUT", `/api/push/devices/${device.id}/preview`, f.config.accessCode, { key })).status).toBe(404);
  });

  test("DB 에는 열쇠도 접속 코드도 남지 않고, 같은 열쇠를 다시 맡기면 쓰지 않는다. 모양이 틀린 열쇠는 받지 않는다", async () => {
    const f = await served(), device = f.phone(), key = newKey();
    await f.allow(device.id, key);
    const row = f.db.query("SELECT * FROM push_devices WHERE id=?").get(device.id);
    expect(JSON.stringify(row)).not.toContain(key); expect(JSON.stringify(row)).not.toContain(code);
    const writes = () => (f.db.query("SELECT total_changes() AS n").get() as { n: number }).n, before = writes();
    await f.allow(device.id, key);
    expect(writes()).toBe(before);
    for (const bad of ["", "짧다", `${key}x`]) expect((await f.call("PUT", `/api/push/devices/${device.id}/preview`, code, { key: bad })).status).toBe(400);
    expect((await f.call("PUT", `/api/push/devices/${randomUUID()}/preview`, code, { key })).status).toBe(404);
    expect(JSON.stringify((await f.call("GET", "/api/push/devices")).body)).not.toContain("preview");
  });

  test("앞 판의 DB 에는 열만 더하고 있던 기기는 그대로 둔다", async () => {
    const f = await served(), device = f.phone();
    f.db.exec("ALTER TABLE push_devices DROP COLUMN preview_hash; ALTER TABLE push_devices DROP COLUMN preview_auth_device");
    const again = openDb(f.config.dbPath);
    try {
      expect(new PushStore(again).requireDevice(device.id)).toMatchObject({ id: device.id, enabled: true });
      expect(again.query("SELECT preview_hash,preview_auth_device FROM push_devices").all()).toEqual([{ preview_hash: null, preview_auth_device: null }]);
    } finally { again.close(); }
  });

  test("지금의 접속 코드를 적은 글은 iPhone 에도 Mac 에도 앞부분을 주지 않는다. 바꾼 뒤에는 새 코드를 본다", async () => {
    const f = await served(), device = f.phone();
    for (const value of [code, "zyxwvutsrqponmlk"]) {
      f.config.accessCode = value;
      const token = await f.allow(device.id, newKey(), value), { event, message } = f.say(`앱에 ${value} 를 넣어 주세요`);
      expect((await f.call("GET", `/api/push/preview/${event.id}`, token)).status).toBe(204);
      expect((await f.call("GET", `/api/messages/${message.id}/preview`, value)).body).toEqual({ text: null });
    }
  });

  test("Mac 앱은 접속 자격으로 같은 규칙의 앞부분을 읽는다", async () => {
    const f = await served(), { message } = f.say();
    expect(await f.call("GET", `/api/messages/${message.id}/preview`)).toEqual({ status: 200, body: { text: "로그인 화면을 고쳤어요." }, cache: "no-store" });
    expect((await f.call("GET", "/api/messages/msg_none/preview")).body).toEqual({ text: null });
    expect((await f.call("GET", "/api/capabilities")).body.capabilities.noticePreview).toBe(true);
  });
});
