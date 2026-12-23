// 0.3.4: 비서 이름에 프로젝트 이름을 붙인다('가게 비서'). 예전에는 모두 '비서'라 알림·세션 이름에서 어느 프로젝트인지 알 수 없었다.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { APNS_TTL_MS, buildAPNsPayload, type APNsNotification } from "../server/push/apns.ts";
import { relayPushBody } from "../server/push/relay.ts";
import { Store } from "../server/store.ts";
import { defaultSecretaryLang, legacySecretaryLang, MAX_NAME, nameProblem, secretaryName } from "../server/text.ts";
import type { PushEventTarget } from "../shared/push.ts";
import type { MemberKind } from "../shared/types.ts";
import { secretaryOn, setup, started } from "./secretary-fixture.ts";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });

function fresh() {
  const db = openDb(":memory:"); closers.push(() => db.close());
  const store = new Store(db, new Bus());
  const project = (name: string) => store.createProject({ name, cwd: "/tmp" });
  const member = (projectId: string, kind: MemberKind, handle: string, name: string) => store.createMember({ projectId, kind, handle, name });
  return { db, store, project, member };
}

describe("이름 만들기", () => {
  test("총괄처럼 프로젝트 이름을 붙인다. 겹치면 번호", () => {
    expect([secretaryName("가게"), secretaryName("Shop", "en"), secretaryName("가게", "ko", 2)]).toEqual(["가게 비서", "Shop Assistant", "가게 비서 2"]);
  });
  test("긴 이름·못 쓰는 글자·반쪽 이모지여도 이름 검사를 지나고 '비서'가 남는다", () => {
    for (const project of ["x".repeat(100), `가게 "본점" [서울] <b>'\``, "가".repeat(35) + "😀😀😀", "[]", "  "]) for (const lang of ["ko", "en"] as const) for (const n of [1, 2, 12]) {
      const name = secretaryName(project, lang, n);
      expect([project, name.length <= MAX_NAME, nameProblem(name), /(?:비서|Assistant)(?: \d+)?$/.test(name), name.isWellFormed()]).toEqual([project, true, null, true, true]);
      expect(defaultSecretaryLang(name, project)).toBe(lang);
    }
  });
  test("서버가 붙인 이름(새것·옛것)만 기본 이름으로 본다", () => {
    expect(["비서", "비서 2", "Assistant", "Assistant 3", "일정 비서", "비서실", "assistant"].map(legacySecretaryLang)).toEqual(["ko", "ko", "en", "en", null, null, null]);
    expect(["가게 비서", "가게 비서 2", "가게 Assistant", "비서", "블로그 비서", "우리 비서"].map(n => defaultSecretaryLang(n, "가게"))).toEqual(["ko", "ko", "en", "ko", null, null]);
  });
});

describe("비서를 띄울 때", () => {
  test("'<프로젝트> 비서' 로 뜨고 핸들은 그대로다. 영어 보고면 '<Project> Assistant'", async () => {
    const t = await secretaryOn();
    expect(t.secretary).toMatchObject({ handle: "secretary", name: "시범 웹 비서" });
    const en = await started();
    en.store.patchSettings({ reportLanguage: "en" });
    await en.orch.setSecretaryMode(en.project.id, { enabled: true });
    expect(en.store.getSecretary(en.project.id)!.name).toBe("시범 웹 Assistant");
  });
  test("같은 이름의 팀장이 있으면 번호를 붙인다. 이름에 못 쓰는 글자가 든 긴 프로젝트에서도 뜬다", async () => {
    const t = await started();
    await t.orch.addMember(t.project.id, { name: "시범 웹 비서", handle: "helper" });
    await t.orch.setSecretaryMode(t.project.id, { enabled: true });
    expect(t.store.getSecretary(t.project.id)!.name).toBe("시범 웹 비서 2");
    const odd = setup();
    odd.store.patchProject(odd.project.id, { name: `"${"긴 이름 ".repeat(15)}"` });
    expect((await odd.orch.ensureSecretary(odd.project.id)).name).toEndWith(" 비서");
  });
  test("옛 이름으로 불러도 그 비서를 찾는다. 그 이름의 팀장이 있으면 팀장이다", () => {
    const { store, project, member } = fresh();
    const p = project("가게");
    expect(store.findMember(p.id, "비서")).toBeNull();
    const secretary = member(p.id, "secretary", "secretary", "가게 비서");
    expect([store.findMember(p.id, "비서")?.id, store.findMember(p.id, "가게 비서")?.id, store.findMember(p.id, "없는 이름")]).toEqual([secretary.id, secretary.id, null]);
    // 비서가 있으면 팀장이 그 이름을 새로 가져가지 못한다. 비서보다 먼저 있던 팀장의 이름은 그대로다.
    expect(() => member(p.id, "worker", "desk", "비서")).toThrow("이미 있는 이름입니다");
    const other = project("서점"), worker = member(other.id, "worker", "desk", "비서");
    member(other.id, "secretary", "secretary", "서점 비서");
    expect(store.findMember(other.id, "비서")?.id).toBe(worker.id);
  });
});

describe("프로젝트 이름을 바꿀 때", () => {
  test("기본 이름은 같은 언어로 따라가고, 직접 바꾼 이름은 그대로다", () => {
    const { store, project, member } = fresh();
    const p = project("가게");
    const secretary = member(p.id, "secretary", "secretary", "가게 Assistant");
    store.patchProject(p.id, { name: "블로그" });
    expect(store.requireMember(secretary.id).name).toBe("블로그 Assistant");
    store.patchMember(secretary.id, { name: "우리 비서" });
    store.patchProject(p.id, { name: "가게" });
    expect(store.requireMember(secretary.id).name).toBe("우리 비서");
  });
  test("새 이름이 팀장과 겹치면 번호를 붙이고 이름 바꾸기는 막지 않는다", () => {
    const { store, project, member } = fresh();
    const p = project("가게");
    const secretary = member(p.id, "secretary", "secretary", "가게 비서");
    member(p.id, "worker", "helper", "블로그 비서");
    store.patchProject(p.id, { name: "블로그" });
    expect(store.requireMember(secretary.id).name).toBe("블로그 비서 2");
    store.patchProject(p.id, { name: "가게" });
    expect(store.requireMember(secretary.id).name).toBe("가게 비서");
  });
});

describe("이미 있는 비서", () => {
  test("DB 를 열 때 기본 이름만 고친다: 번호 붙은 것·영어·보관한 프로젝트·겹친 이름. 여러 번 열어도 같다", () => {
    const home = mkdtempSync(join(tmpdir(), "iamceo-secname-")); closers.push(() => rmSync(home, { recursive: true, force: true }));
    const path = join(home, "db.sqlite");
    const names: Record<string, string> = {};
    let db = openDb(path);
    let store = new Store(db, new Bus());
    const add = (project: string, name: string, worker?: string) => {
      const p = store.createProject({ name: project, cwd: "/tmp" });
      if (worker) store.createMember({ projectId: p.id, kind: "worker", handle: "helper", name: worker });
      names[store.createMember({ projectId: p.id, kind: "secretary", handle: "secretary", name }).id] = project;
      return p;
    };
    add("가게", "비서"); add("Shop", "Assistant"); add("블로그", "비서 2", "비서"); add("창고", "비서", "창고 비서"); add("달력", "우리 비서"); add("[]", "비서");
    store.patchProject(add("옛 가게", "비서").id, { archived: true });
    const old = store.createMessage({ projectId: store.listAllMembers()[0]!.projectId, memberId: store.listAllMembers()[0]!.id, who: "비서", kind: "답변", title: "", body: "글" });
    db.close();
    const read = () => {
      db = openDb(path);
      store = new Store(db, new Bus());
      const members = store.listAllMembers();
      const out = { secretaries: Object.fromEntries(members.filter(m => m.kind === "secretary").map(m => [names[m.id]!, m.name])),
        workers: members.filter(m => m.kind === "worker").map(m => m.name), revisions: db.query("SELECT id, config_revision, updated_at FROM members ORDER BY id").all(), who: store.requireMessage(old.id).who };
      db.close();
      return out;
    };
    const first = read();
    expect(first.secretaries).toEqual({ 가게: "가게 비서", Shop: "Shop Assistant", 블로그: "블로그 비서", 창고: "창고 비서 2", 달력: "우리 비서", "[]": "비서", "옛 가게": "옛 가게 비서" });
    expect(first.workers.sort()).toEqual(["비서", "창고 비서"]);
    // 지난 글에 적힌 이름은 그때 그대로다(총괄과 같다).
    expect(first.who).toBe("비서");
    expect(read()).toEqual(first);
  });
  test("이름을 고쳐 쓰지 못해도 서버는 뜬다", () => {
    const { db, project, member } = fresh();
    const secretary = member(project("가게").id, "secretary", "secretary", "비서");
    db.exec("CREATE TRIGGER no_rename BEFORE UPDATE OF name ON members BEGIN SELECT RAISE(ABORT, 'locked'); END");
    expect(new Store(db, new Bus()).requireMember(secretary.id).name).toBe("비서");
    db.exec("DROP TRIGGER no_rename");
    expect(new Store(db, new Bus()).requireMember(secretary.id).name).toBe("가게 비서");
  });
});

describe("iPhone 알림의 제목 바꾸기 표시", () => {
  const build = (kind: APNsNotification["kind"], target: PushEventTarget): APNsNotification => ({ environment: "production", deviceToken: "ab".repeat(32), deliveryId: randomUUID(), eventId: randomUUID(),
    serverId: randomUUID(), kind, target, occurredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + APNS_TTL_MS[kind]).toISOString() });
  test("프로젝트가 있는 알림에만 mutable-content 1. 제목은 IAMCEO 그대로다", () => {
    const chat = { screen: "chat", projectId: "p_1", memberId: "m_1", messageId: "msg_1" } as const, team = { screen: "team", projectId: "p_1", memberId: "m_1" } as const;
    const cases: [APNsNotification["kind"], PushEventTarget, 1 | undefined][] = [["decision", { screen: "inbox", projectId: "p_1", decisionId: "d_1" }, 1], ["approval_wait", team, 1], ["error", team, 1],
      ["report_complete", chat, 1], ["report_blocked", chat, 1], ["secretary_reply", chat, 1], ["todo_created", { screen: "home", projectId: "p_1" }, 1],
      ["test", { screen: "home" }, undefined], ["tailnet_off", { screen: "home" }, undefined], ["cli_update", { screen: "home", cli: "claude", version: "2.1.332" }, undefined]];
    for (const [kind, target, mutable] of cases) {
      const { aps } = buildAPNsPayload(build(kind, target));
      expect([kind, aps["mutable-content"], aps.alert.title]).toEqual([kind, mutable, "IAMCEO"]);
    }
  });
  test("중계에 보내는 본문은 그대로다(옛 중계가 모르는 칸이 없다)", () => {
    const body = relayPushBody(build("secretary_reply", { screen: "chat", projectId: "p_1", memberId: "m_1", messageId: "msg_1" }));
    expect(Object.keys(body).sort()).toEqual(["eventId", "expiresAt", "id", "kind", "lang", "serverId", "target", "token"]);
  });
});
