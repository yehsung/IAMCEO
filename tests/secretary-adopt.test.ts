// 0.4.0 옛 기본 모드 없애기: 비서 없이 쓰던 서버를 비서와 일하는 서버로 옮기기(server/secretary-adopt.ts).
// T 번호는 설계의 출시 조건 표다. HTTP·알림에 이어 붙인 뒤에야 볼 수 있는 것은 끝에 todo 로 남긴다. 글은 모두 지어낸 것이다.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { ownerMessageText } from "../server/owner-delivery.ts";
import { PushEventRecorder } from "../server/push/events.ts";
import { PushStore } from "../server/push/store.ts";
import { adoptAll, adoptFailures, adoptOne, adoptSome, refuseSecretaryOff, SECRETARY_ALWAYS, waitingAdoption, warmOrder, warmSecretaries, type AdoptPort } from "../server/secretary-adopt.ts";
import { adoptionOf, answersCarried, carriedLeft, earlierWorkReports, settleCarried } from "../server/secretary-carry.ts";
import { allowedSecretaryAis, chooseSecretaryAi, decideSecretaryStart, readSecretaryAiTrace, secretaryIntroField, secretarySetup, secretarySilent, seeSecretaryIntro, setupRetryMs, type AiReadiness, type SecretaryAiTrace } from "../server/secretary-setup.ts";
import { Store } from "../server/store.ts";
import type { CliProvider } from "../shared/types.ts";
import { fillOldServer, hasTag, insertRow, keepsake, oldCode, OLD_SHAPES, SAMPLE_TAGS, type FillOptions, type OldShape } from "./old-server.ts";
import { setup as orchestrated, started } from "./secretary-fixture.ts";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });
const V33 = OLD_SHAPES[3]!, USED_OFF = OLD_SHAPES[5]!;

/** 지어낸 옛 서버를 지금 코드로 연다. edit 는 옮기기 전(옛 서버가 돌던 때)의 DB 를 고친다. */
function old(shape: OldShape = V33, opts: FillOptions & { edit?: (db: Database, home: string) => void } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-adopt-"))), path = join(home, "iamceo.db");
  closers.push(() => rmSync(home, { recursive: true, force: true }));
  const made = shape.build(path);
  fillOldServer(made, { ...shape.fill, ...opts });
  opts.edit?.(made, home);
  const before = keepsake(made);
  made.close();
  return { ...open(home, path), before };
}
function open(home: string, path: string) {
  const since = Date.now(), db = openDb(path), store = new Store(db, new Bus(), new PushEventRecorder(new PushStore(db)));
  closers.push(() => db.close());
  const adopt = (more: Partial<AdoptPort & { dbPath: string }> = {}) => adoptAll({ store, home, dbPath: path, since, always: true, ...more });
  const one = (id: string, via: "upgrade" | "unarchive", more: Partial<AdoptPort> = {}) => adoptOne({ store, home, dbPath: path, always: true, ...more }, id, via);
  return { home, path, since, db, store, adopt, one };
}
/** 견줄 수 있는 DB 전체. */
const dump = (db: Database): Record<string, unknown[]> => Object.fromEntries(db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' ORDER BY name").all()
  .map(({ name }) => [name, db.query(`SELECT * FROM "${name}"`).all()]));
const setting = (db: Database, key: string) => JSON.parse(db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? "null");
const secretaries = (store: Store, id: string) => store.listMembers(id).filter(m => m.kind === "secretary");
const greeting = (store: Store, id: string) => { const at = adoptionOf(store, id)?.greetingId; return at ? store.getMessage(at) : null; };
const run = (db: Database, id: string, deliveries: string[], phase = "running", result: string | null = null, at = new Date().toISOString()) =>
  db.query("INSERT INTO execution_journal (run_id, member_id, project_id, generation, terminal_identity_json, delivery_ids_json, phase, result, created_at, updated_at) VALUES (?, 'lead', 'shop', 0, '{}', ?, ?, ?, ?, ?)").run(id, JSON.stringify(deliveries), phase, result, at, at);
const closeDelivery = (db: Database, id: string) => db.query("UPDATE deliveries SET status = 'delivered' WHERE id = ?").run(id);
const endRun = (db: Database, id: string, result = "success") => db.query("UPDATE execution_journal SET phase = 'ended', result = ?, ended_at = ? WHERE run_id = ?").run(result, new Date().toISOString(), id);

test("문지기는 켜져 있다. 끄면 아무것도 바뀌지 않는다", () => {
  expect(SECRETARY_ALWAYS).toBe(true);
  const t = old(), before = dump(t.db), files = readdirSync(t.home).sort();
  expect(adoptAll({ store: t.store, home: t.home, dbPath: t.path, since: t.since, always: false })).toEqual({ adopted: [], failed: [] });
  expect(adoptOne({ store: t.store, home: t.home, dbPath: t.path, always: false }, "shop", "upgrade")).toBe(false);
  expect(dump(t.db)).toEqual(before);
  expect(readdirSync(t.home).sort()).toEqual(files);
  expect(() => refuseSecretaryOff(false, false)).not.toThrow();
  expect(() => refuseSecretaryOff(false, true)).toThrow("이제 모든 프로젝트에서 비서와 일해요");
  expect(() => refuseSecretaryOff(true, true)).not.toThrow();
});

describe("옛 판에서 올라오기", () => {
  /** T1·T2·T4: 있던 것은 그대로, 비서는 하나, 줄 선 대표 글만 비서에게. */
  function moved(t: ReturnType<typeof open> & { before: Record<string, unknown[]> }, journal: boolean) {
    const queued = t.store.listPending("lead");
    expect(t.adopt()).toEqual({ adopted: ["shop", "blog", "empty"], failed: [] });
    expect(keepsake(t.db)).toEqual(t.before);
    for (const id of ["shop", "blog", "empty"]) {
      expect(secretaries(t.store, id)).toHaveLength(1);
      expect(t.store.secretaryModeOn(id)).toBe(true);
    }
    for (const id of ["hq", "old"]) { expect(secretaries(t.store, id)).toHaveLength(0); expect(t.store.secretaryModeOn(id)).toBe(false); }
    const mine = t.store.listPending(t.store.getSecretary("shop")!.id);
    expect(mine.map(d => d.refId)).toEqual(["m_wait1", "m_wait2"]);
    expect(mine.every(d => d.kind === "user_message" && d.status === "queued")).toBe(true);
    // 총괄 앞의 나머지는 번호·차례·글까지 그대로다. 뒤에 안내 하나만 는다.
    const left = t.store.listPending("lead"), rest = queued.filter(d => !["d_wait1", "d_wait2"].includes(d.id));
    expect(rest.map(d => d.id)).toEqual(["d_report", "d_answer", "d_todo", "d_system"]);
    expect(left.slice(0, -1)).toEqual(rest);
    expect(left.at(-1)).toMatchObject({ kind: "system", wake: false });
    expect(left.at(-1)!.text).toContain("너는 PM 으로 일을 나눈다");
    expect(adoptionOf(t.store, "shop")).toMatchObject({ carried: journal ? ["m_now"] : [], carriedDecisions: ["c_answered"] });
    // 두 번째는 할 일이 없다.
    const once = dump(t.db);
    expect(t.adopt()).toEqual({ adopted: [], failed: [] });
    expect(t.one("shop", "upgrade")).toBe(true);
    expect(dump(t.db)).toEqual(once);
  }
  for (const shape of OLD_SHAPES) test(`T1·T2·T4 ${shape.name}`, () => moved(old(shape), !shape.fill?.oldBackend));

  // 모든 판은 bun scripts/old-server-db.ts 로 돌린다.
  for (const tag of SAMPLE_TAGS) test.skipIf(!hasTag(tag))(`T1·T30 ${tag} 의 진짜 코드가 만든 DB`, () => {
    const code = oldCode(tag);
    closers.push(() => code.remove());
    let version = 0;
    const t = old({ name: tag, fill: tag === "v0.1.0" ? { oldBackend: true } : {}, build: path => { version = code.open(path); return new Database(path); } });
    moved(t, tag !== "v0.1.0");
    // 전환에 쓴 사본은 그 판의 코드로 다시 열린다.
    const kept = join(t.home, adoptionOf(t.store, "shop")!.backup!);
    expect(code.open(kept)).toBe(version);
  }, 30_000);

  test("T18 이미 비서와 일하는 프로젝트는 그대로다", () => {
    const t = old(USED_OFF, { secretary: "on" });
    const shop = () => ({ members: t.db.query("SELECT * FROM members WHERE project_id = 'shop'").all(), deliveries: t.db.query("SELECT * FROM deliveries WHERE project_id = 'shop'").all(),
      messages: t.db.query("SELECT * FROM messages WHERE project_id = 'shop'").all(), mode: setting(t.db, "secretaryMode").shop, flow: setting(t.db, "projectFlow")?.shop, project: t.store.requireProject("shop") });
    const before = shop();
    expect(t.adopt().adopted).toEqual(["blog", "empty"]);
    expect(shop()).toEqual(before);
    expect(adoptionOf(t.store, "shop")).toBeNull();
    // 비서를 써 본 사람에게는 안내 카드가 없다(T29).
    expect(secretaryIntroField(t.store)).toEqual({});
  });

  test("비서와 일하기로 했지만 실행을 켜지 않아 비서가 없는 프로젝트는 자리만 만든다", () => {
    const t = old();
    t.store.setSecretaryMode("shop", { enabled: true, cli: "codex" });
    const messages = t.db.query("SELECT COUNT(*) AS n FROM messages").get(), queued = t.store.listPending("lead");
    expect(t.one("shop", "upgrade")).toBe(true);
    expect(secretaries(t.store, "shop")).toMatchObject([{ cli: "codex", sessionId: null, status: "idle" }]);
    expect(t.store.listPending("lead")).toEqual(queued);
    expect(t.db.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual(messages);
    expect(adoptionOf(t.store, "shop")).toBeNull();
  });

  test("T24 팀장이 secretary 라는 핸들과 비서 이름을 이미 써도 바뀐다", () => {
    const t = old(V33, { edit: db => { db.query("UPDATE members SET handle = 'secretary', name = '가게 비서' WHERE id = 'tester'").run(); } });
    t.adopt();
    expect(secretaries(t.store, "shop")).toMatchObject([{ handle: "secretary-2", name: "가게 비서 2" }]);
    expect(t.store.requireMember("tester")).toMatchObject({ handle: "secretary", name: "가게 비서", kind: "worker" });
  });

  test("T31 편입만 한 프로젝트: 총괄이 생기지 않고 편입 표시가 남는다", () => {
    const t = old();
    t.adopt();
    expect(t.store.getConductor("blog")).toBeNull();
    expect(t.store.runnerByAdopt("blog")).toBe(true);
  });

  test("비서는 프로젝트에 하나다", () => {
    const t = old();
    t.adopt();
    expect(() => t.store.createMember({ projectId: "shop", kind: "secretary", handle: "secretary-9", name: "둘째 비서" })).toThrow("이미 비서가 있습니다");
    expect(secretaries(t.store, "shop")).toHaveLength(1);
  });

  test("옮길 것을 고르지 않으면 예전처럼 모두 옮긴다(비서 모드를 끌 때의 길)", () => {
    const t = old();
    expect(t.store.reassignPending("lead", () => null)).toEqual([]);
    expect(t.store.listPending("lead")).toEqual([]);
  });
});

describe("줄 선 대표 글", () => {
  test("받는 이가 총괄로 적힌 글도 비서에게 한 말이 되고, 보류 까닭을 지운다", () => {
    const t = old();
    t.adopt();
    expect(t.store.getMessage("m_wait1")).toMatchObject({ targetMemberId: null, targetName: null, delivery: "queued", deliveryNote: null });
    const [first] = t.store.listPending(t.store.getSecretary("shop")!.id);
    expect(first!.text).toStartWith("[대표] \"로고도 바꿔 줘\"\n#m_wait1");
  });

  test("T27 첨부는 비서의 폴더로 복제하고, 원본이 없으면 그 말을 붙여 옮긴다", () => {
    const t = old(V33, { edit: (db, home) => {
      const path = join(home, "note.txt");
      writeFileSync(path, "글");
      const files = JSON.parse(db.query<{ attachments: string }, []>("SELECT attachments FROM messages WHERE id = 'm_wait2'").get()!.attachments);
      db.query("UPDATE messages SET attachments = ? WHERE id = 'm_wait2'").run(JSON.stringify([...files, { ...files[0], id: "a_note", name: "note.txt", mime: "text/plain", path }]));
    } });
    expect(t.adopt().failed).toEqual([]);
    const secretary = t.store.getSecretary("shop")!, text = t.store.listPending(secretary.id)[1]!.text, copy = join(t.home, "inbox", secretary.id, "a_note-note.txt");
    expect(readFileSync(copy, "utf8")).toBe("글");
    expect(text).toContain(copy);
    expect(text).toContain("첨부 원본을 찾지 못했다: logo.png.");
  });

  test("비서의 첨부 폴더를 만들지 못해도 글은 원래 첨부 자리와 함께 옮긴다", () => {
    const t = old(V33, { edit: (db, home) => {
      const path = join(home, "logo.png");
      writeFileSync(path, "그림");
      writeFileSync(join(home, "inbox"), "폴더가 아님");
      db.query("UPDATE messages SET attachments = replace(attachments, '/fixture/none/logo.png', ?) WHERE id = 'm_wait2'").run(path);
    } });
    expect(t.adopt()).toEqual({ adopted: ["shop", "blog", "empty"], failed: [] });
    const text = t.store.listPending(t.store.getSecretary("shop")!.id)[1]!.text;
    expect(text).toContain(join(t.home, "logo.png"));
    expect(text).not.toContain("찾지 못했다");
  });

  test("전달 글은 서버가 평소에 만드는 글과 글자까지 같다", async () => {
    const f = await started();
    const path = join(f.work, "그림.txt");
    writeFileSync(path, "그림");
    const attachment = f.store.createAttachment({ id: "a_fix", name: "그림.txt", mime: "text/plain", size: 6, path });
    const file = f.store.createFile({ projectId: f.project.id, title: "시안", body: "본문" });
    const message = await f.orch.sendUserMessage(f.project.id, { text: "이대로\n해 줘", contextFileId: file.id, attachmentIds: [attachment.id] });
    const [delivery] = f.store.listDeliveriesByRef("message", message.id, f.project.id);
    expect(message.attachments).toHaveLength(1);
    expect(delivery!.text).toContain("시안");
    expect(ownerMessageText(f.store, f.home, f.pm, f.store.requireMessage(message.id))).toBe(delivery!.text);
  });
});

describe("T3 하던 턴의 답은 대표 대화에 남는다", () => {
  /** 총괄 앞에 결재 답이 없는 서버. */
  const noAnswer = (db: Database) => { db.query("DELETE FROM deliveries WHERE id = 'd_answer'").run(); db.query("UPDATE decisions SET status = 'delivered' WHERE id = 'c_answered'").run(); };
  /** 이 글들을 실은 턴이 돌고 끝난다. 도는 동안과 닫은 뒤의 판정, 끝냈다고 적었는가를 준다. */
  const turn = (t: ReturnType<typeof old>, id: string, deliveries: string[]) => {
    for (const d of deliveries) closeDelivery(t.db, d);
    run(t.db, id, deliveries);
    const during = answersCarried(t.store, "shop", "lead");
    endRun(t.db, id);
    return [during, answersCarried(t.store, "shop", "lead"), settleCarried(t.store, "shop")];
  };

  test("받아 둔 글의 턴, 그 끝 글, 보고 보완까지 이어지고 새 일의 턴부터는 아니다", () => {
    const t = old(V33, { edit: noAnswer });
    expect(answersCarried(t.store, "shop", "lead")).toBe(false); // 옮기기 전
    t.adopt();
    const says = () => answersCarried(t.store, "shop", "lead"), left = () => carriedLeft(t.store, "shop", "lead");
    expect([says(), left()]).toEqual([true, true]);
    expect(answersCarried(t.store, "shop", "maker")).toBe(false);
    expect(settleCarried(t.store, "shop")).toBe(false);
    // 실행을 닫은 뒤에 쓰는 끝 글도 같은 칸이다.
    endRun(t.db, "run_now");
    expect([says(), left()]).toEqual([true, false]);
    // 보고 보완은 줄에 선 때부터 남은 일이다.
    const more = t.store.enqueue({ projectId: "shop", memberId: "lead", kind: "system", text: "[시스템] 보고 보완: 실행 run_now의 결과만 post로 알려 주세요." });
    expect(left()).toBe(true);
    t.db.query("UPDATE deliveries SET status = 'delivered' WHERE id = ?").run(more.id);
    run(t.db, "run_more", [more.id]);
    expect([says(), left()]).toEqual([true, true]);
    endRun(t.db, "run_more");
    // 전환 뒤에 받은 일의 턴이다.
    const request = t.store.enqueue({ projectId: "shop", memberId: "lead", kind: "request", text: "[비서 요청] 로고 바꾸기" });
    run(t.db, "run_new", [request.id]);
    expect([says(), left()]).toEqual([false, false]);
    expect(settleCarried(t.store, "shop")).toBe(true);
    expect(adoptionOf(t.store, "shop")!.settledAt).toBeTruthy();
    expect(settleCarried(t.store, "shop")).toBe(false);
  });

  test("뒤 작업을 남기고 닫힌 턴은 아직 답하지 않은 것이다. 그 뒤에 스스로 여는 턴의 답까지 대표 대화다", () => {
    const behind = (terminal: string | null, endedAt = new Date().toISOString()) => {
      const t = old(V33, { edit: db => {
        noAnswer(db); endRun(db, "run_now");
        db.query("UPDATE members SET pane_id = 'pane_lead' WHERE id = 'lead'").run();
        db.query("UPDATE execution_journal SET reason = 'claude_background_task', terminal_identity_json = ?, ended_at = ? WHERE run_id = 'run_now'").run(JSON.stringify(terminal ? { terminalId: terminal } : {}), endedAt);
      } });
      t.adopt();
      return { t, carried: adoptionOf(t.store, "shop")!.carried };
    };
    const { t, carried } = behind("pane_lead");
    expect(carried).toEqual(["m_now"]);
    expect([answersCarried(t.store, "shop", "lead"), settleCarried(t.store, "shop")]).toEqual([true, false]);
    // 다른 터미널의 옛 작업, 하루가 지난 것은 기다리지 않는다.
    expect(behind("pane_old").carried).toEqual([]);
    expect(behind("pane_lead", new Date(Date.now() - 25 * 3_600_000).toISOString()).carried).toEqual([]);
  });

  test("사용 한도로 끊긴 턴도 받아 둔 글이고, 이어 하는 턴의 답까지 대표 대화다", async () => {
    const { USAGE_RESUME_TEXT } = await import("../server/api-outage.ts");
    // 한도에 걸리기 전에 '확인해 보겠다'고 말해 둔 것은 답을 마친 것이 아니다.
    const t = old(V33, { edit: db => {
      insertRow(db, "messages", { id: "m_soon", project_id: "shop", at: new Date(Date.now() - 20 * 60_000).toISOString(), mine: 0, member_id: "lead", who: "가게 총괄", kind: "답변", title: "", body: "확인해서 알려 드리겠습니다", attachments: "[]" });
      endRun(db, "run_now", "error");
    } });
    t.adopt();
    expect(adoptionOf(t.store, "shop")!.carried).toEqual(["m_now"]);
    const resume = t.store.enqueue({ projectId: "shop", memberId: "lead", kind: "system", text: USAGE_RESUME_TEXT });
    t.db.query("UPDATE deliveries SET status = 'delivered' WHERE id = ?").run(resume.id);
    run(t.db, "run_resume", [resume.id]);
    expect(answersCarried(t.store, "shop", "lead")).toBe(true);
  });

  test("오래전에 끊기고 이어지지 않은 턴은 기다리지 않는다", () => {
    const long = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const t = old(V33, { edit: db => { endRun(db, "run_now", "error"); db.query("UPDATE execution_journal SET created_at = ?1, ended_at = ?1 WHERE run_id = 'run_now'").run(long); noAnswer(db); } });
    t.adopt();
    expect(adoptionOf(t.store, "shop")!.carried).toEqual([]);
    expect(carriedLeft(t.store, "shop", "lead")).toBe(false);
  });

  test("이틀 전에 끊긴 턴: PM 으로 바뀌는 것은 막지 않지만, 뒤에 이어 한 답은 대표 대화다. 이레가 지나면 끝낸다", async () => {
    const { USAGE_RESUME_TEXT } = await import("../server/api-outage.ts");
    const t = old(V33, { edit: db => { noAnswer(db); endRun(db, "run_now", "error"); db.query("UPDATE execution_journal SET created_at = ?1, ended_at = ?1 WHERE run_id = 'run_now'").run(new Date(Date.now() - 2 * 86_400_000).toISOString()); } });
    t.adopt();
    expect(carriedLeft(t.store, "shop", "lead")).toBe(false);
    expect(settleCarried(t.store, "shop")).toBe(false);
    const resume = t.store.enqueue({ projectId: "shop", memberId: "lead", kind: "system", text: USAGE_RESUME_TEXT });
    expect(turn(t, "run_resume", [resume.id])).toEqual([true, true, true]);
    const never = old(V33, { edit: db => { noAnswer(db); endRun(db, "run_now", "error"); } });
    never.adopt();
    expect(settleCarried(never.store, "shop", Date.now() + 8 * 86_400_000)).toBe(true);
  });

  test("넣다 만 글이 다시 총괄의 줄에 서도, 그 글의 턴까지 마쳐야 끝난다", () => {
    const back: [string, (db: Database) => void, (db: Database) => void, string][] = [
      ["넣는 중에 꺼져 줄로 돌아옴", db => { db.query("UPDATE deliveries SET status = 'delivering' WHERE id = 'd_wait2'").run(); }, () => {}, "d_wait2"],
      ["들어가지 않은 것으로 확인됨", db => { db.query("UPDATE delivery_recovery SET phase = 'checking' WHERE delivery_id = 'd_wait2'").run(); }, db => { db.query("UPDATE delivery_recovery SET phase = 'resolved', reason = 'not_received' WHERE delivery_id = 'd_wait2'").run(); }, "d_wait2"],
    ];
    for (const [label, before, after, id] of back) {
      const t = old(V33, { edit: db => { noAnswer(db); before(db); } });
      t.adopt();
      expect([label, adoptionOf(t.store, "shop")!.carried.sort()]).toEqual([label, ["m_now", "m_wait2"]]);
      t.store.requeueDelivering();
      after(t.db);
      endRun(t.db, "run_now");
      expect([label, settleCarried(t.store, "shop"), carriedLeft(t.store, "shop", "lead")]).toEqual([label, false, true]);
      expect([label, ...turn(t, "run_wait", [id])]).toEqual([label, true, true, true]);
    }
  });

  test("대표가 정해야 풀리는 글은 PM 으로 바뀌는 것을 막지 않고, 다시 보내면 그 답은 대표 대화다", () => {
    const t = old(V33, { edit: db => { noAnswer(db); db.query("UPDATE delivery_recovery SET phase = 'needs_owner' WHERE delivery_id = 'd_wait2'").run(); } });
    t.adopt();
    endRun(t.db, "run_now");
    expect([carriedLeft(t.store, "shop", "lead"), settleCarried(t.store, "shop")]).toEqual([false, false]);
    expect(turn(t, "run_wait", ["d_wait2"])).toEqual([true, true, true]);
    // 그만 보내기로 하면 더 기다릴 것이 없다.
    const stopped = old(V33, { edit: db => { noAnswer(db); db.query("UPDATE delivery_recovery SET phase = 'needs_owner' WHERE delivery_id = 'd_wait2'").run(); } });
    stopped.adopt();
    endRun(stopped.db, "run_now");
    stopped.db.query("UPDATE delivery_recovery SET phase = 'stopped' WHERE delivery_id = 'd_wait2'").run();
    stopped.db.query("UPDATE deliveries SET status = 'failed' WHERE id = 'd_wait2'").run();
    expect(settleCarried(stopped.store, "shop")).toBe(true);
  });

  test("전환 앞에 총괄이 올린 결재: 그 답으로 한 일의 결과는 대표 대화다", () => {
    const t = old(V33, { edit: db => {
      // 앞서 답한 턴에서 올려 둔, 아직 열린 결재.
      run(db, "run_ask", ["d_now"], "ended", "success", new Date(Date.now() - 25 * 60_000).toISOString());
      db.query("DELETE FROM execution_journal WHERE run_id = 'run_now'").run();
      insertRow(db, "decisions", { id: "c_lead", project_id: "shop", member_id: "lead", who: "가게 총괄", title: "영수증 모양", detail: "", options: "[]", status: "open", created_at: new Date(Date.now() - 24 * 60_000).toISOString() });
    } });
    t.adopt();
    expect(adoptionOf(t.store, "shop")).toMatchObject({ carried: ["m_now"], carriedDecisions: ["c_answered", "c_lead"] });
    expect(carriedLeft(t.store, "shop", "lead")).toBe(true); // 줄 선 결재 답
    expect(turn(t, "run_answer", ["d_answer"])).toEqual([true, true, false]);
    // 열린 결재는 언제 답할지 모르므로 기다리지 않는다. 답이 오면 그 턴은 대표 대화다.
    expect(carriedLeft(t.store, "shop", "lead")).toBe(false);
    expect(turn(t, "run_other", ["d_report"])).toEqual([false, false, false]);
    t.db.query("UPDATE decisions SET status = 'answered' WHERE id = 'c_lead'").run();
    const answer = t.store.enqueue({ projectId: "shop", memberId: "lead", kind: "answer", text: "[대표 답]", refType: "decision", refId: "c_lead" });
    expect(carriedLeft(t.store, "shop", "lead")).toBe(true);
    t.db.query("UPDATE decisions SET status = 'delivered' WHERE id = 'c_lead'").run();
    expect(turn(t, "run_lead", [answer.id])).toEqual([true, true, true]);
  });

  test("넣지 못하고 돌아와 비서에게 옮긴 글은 총괄의 받아 둔 글이 아니다", () => {
    const t = old(V33, { edit: db => { endRun(db, "run_now"); run(db, "run_refused", ["d_wait2"], "ended", "error"); } });
    t.adopt();
    expect(t.store.listPending(t.store.getSecretary("shop")!.id).map(d => d.refId)).toEqual(["m_wait1", "m_wait2"]);
    expect(adoptionOf(t.store, "shop")!.carried).toEqual([]);
  });

  test("넣었는지 모르는 글은 총괄에게 두고 받아 둔 글로 센다", () => {
    const t = old(V33, { edit: db => { db.query("UPDATE delivery_recovery SET phase = 'checking' WHERE delivery_id = 'd_wait1'").run(); } });
    t.adopt();
    expect(t.store.listPending(t.store.getSecretary("shop")!.id).map(d => d.refId)).toEqual(["m_wait2"]);
    expect(t.store.listPending("lead").map(d => d.id)).toContain("d_wait1");
    expect(adoptionOf(t.store, "shop")!.carried.sort()).toEqual(["m_now", "m_wait1"]);
    expect(t.store.getMessage("m_wait1")!.targetMemberId).toBe("lead");
  });

  test("T28 옛 실행기의 총괄: 받아 둔 글을 적되 이어 답하기는 걸지 않는다", () => {
    const t = old(V33, { oldBackend: true });
    t.adopt();
    expect(adoptionOf(t.store, "shop")).toMatchObject({ legacyLead: true, carried: ["m_now"] });
    expect(answersCarried(t.store, "shop", "lead")).toBe(false);
    expect(carriedLeft(t.store, "shop", "lead")).toBe(false);
  });

  test("직접 붙인 총괄은 전환 뒤 첫 결과 글까지가 그 답이다", () => {
    const t = old(V33, { edit: db => { db.query("UPDATE members SET origin = 'manual' WHERE id = 'lead'").run(); } });
    t.adopt();
    expect(answersCarried(t.store, "shop", "lead")).toBe(true);
    t.store.createMessage({ projectId: "shop", memberId: "lead", who: "가게 총괄", kind: "진행", body: "보고 있습니다" });
    expect(answersCarried(t.store, "shop", "lead")).toBe(true);
    t.store.createMessage({ projectId: "shop", memberId: "lead", who: "가게 총괄", kind: "답변", body: "내일 됩니다" });
    expect(answersCarried(t.store, "shop", "lead")).toBe(false);
  });

  test("T6 전환 앞에 맡긴 일의 결과를 맡긴 수만큼, 14일까지 확인한다", () => {
    const t = old();
    t.adopt();
    const says = (memberId: string, kind: "완료" | "진행") => t.store.createMessage({ projectId: "shop", memberId, who: "팀장", kind, title: "영수증", body: "글" }).id;
    const going = says("maker", "진행"), done = says("maker", "완료"), again = says("maker", "완료"), other = says("tester", "완료");
    expect(earlierWorkReports(t.store, "shop", [going, done, again, other])).toEqual([done]);
    expect(earlierWorkReports(t.store, "shop", [done], Date.now() + 15 * 86_400_000)).toEqual([]);
    expect(earlierWorkReports(t.store, "blog", [done])).toEqual([]);
  });

  test("T6 맡긴 일이 둘이면 완료 둘을, 막힘 뒤에는 완료까지 확인한다. 전환 뒤의 요청에 이어진 보고는 세지 않는다", () => {
    const t = old(V33, { edit: db => { insertRow(db, "deliveries", { id: "d_refund", project_id: "shop", member_id: "maker", kind: "instruction", text: "할 일: 환불", wake: 1, urgent: 0, status: "delivered", created_at: new Date(Date.now() - 100 * 60_000).toISOString() }); } });
    t.adopt();
    const says = (kind: "완료" | "막힘") => t.store.createMessage({ projectId: "shop", memberId: "maker", who: "결제 담당", kind, title: "일", body: "글" }).id;
    const linked = says("완료"), stuck = says("막힘"), one = says("완료"), two = says("완료"), three = says("완료");
    t.db.exec("PRAGMA foreign_keys = OFF");
    insertRow(t.db, "owner_request_links", { request_id: "q", delivery_id: "d_new", member_id: "maker", created_at: new Date().toISOString(), reported_kind: "완료", report_message_id: linked });
    expect(earlierWorkReports(t.store, "shop", [linked, stuck, one, two, three])).toEqual([stuck, one, two]);
    expect(earlierWorkReports(t.store, "shop", [two])).toEqual([two]);
  });
});

describe("T8·T9 비서가 쓸 AI", () => {
  const trace = (more: Partial<SecretaryAiTrace> = {}): SecretaryAiTrace => ({ opened: null, talked: more.opened ?? null, saved: null, used: [], chief: "claude", ...more });
  const off = (cli: CliProvider) => ({ enabled: false, cli });
  test("흔적으로 고른다", () => {
    const rows: [string, SecretaryAiTrace, CliProvider][] = [
      ["쓰던 AI 하나", trace({ used: ["codex"] }), "codex"],
      ["여럿이면 Gemini, Claude, Codex 차례", trace({ used: ["gemini", "claude"] }), "gemini"],
      ["흔적이 없으면 총괄의 AI", trace({ chief: "codex" }), "codex"],
      ["꺼 둔 설정의 claude 는 고른 값이다", trace({ saved: off("claude"), used: ["gemini"] }), "claude"],
      ["꺼 둔 설정의 gemini 는 처음 값일 수 있다", trace({ saved: off("gemini"), used: ["claude"] }), "claude"],
      ["써 본 gemini 면 쓴다", trace({ saved: off("gemini"), used: ["gemini", "claude"] }), "gemini"],
      ["세션을 연 비서가 있으면 그 AI 그대로", trace({ opened: "claude", saved: off("gemini"), used: ["gemini", "claude"] }), "claude"],
      ["비서를 끈 채 바꿔 둔 AI 가 쓰던 AI 보다 먼저다", trace({ opened: "gemini", saved: off("claude"), used: ["gemini"] }), "claude"],
      ["비서를 끈 채 바꿔 둔 AI 가 쓰던 AI 보다 먼저다(Codex)", trace({ opened: "claude", saved: off("codex"), used: ["gemini", "claude"] }), "codex"],
      ["지금 AI 로 열지 못한 비서는 마지막으로 열었던 AI", trace({ talked: "claude", saved: off("gemini"), used: ["gemini", "claude"] }), "claude"],
      ["켜 둔 비서는 세션을 연 AI 그대로", trace({ opened: "claude", saved: { enabled: true, cli: "gemini" }, used: ["claude"] }), "claude"],
      ["켜 둔 설정은 그대로", trace({ saved: { enabled: true, cli: "gemini" }, used: ["claude"] }), "gemini"],
    ];
    for (const [label, given, cli] of rows) expect([label, chooseSecretaryAi(given)]).toEqual([label, cli]);
  });

  test("띄우기 앞: 쓰던 AI 가 막히면 다음 쓰던 AI, 이어 온 대화가 있으면 묻고, 쓴 적 없는 것은 보이기만 한다", () => {
    const two = trace({ used: ["claude", "codex"] });
    expect(decideSecretaryStart(two, { claude: "ready", codex: "ready" })).toEqual({ start: "claude" });
    expect(decideSecretaryStart(two, {})).toEqual({ start: "claude" }); // 모르면 쓰던 것은 되는 것으로 본다
    expect(decideSecretaryStart(two, { claude: "login_needed", codex: "ready" })).toEqual({ start: "codex" });
    expect(decideSecretaryStart(two, { claude: "login_needed", codex: "not_installed", gemini: "ready" })).toEqual({ needs: { cli: "claude", reason: "login_needed", offer: ["gemini"] } });
    expect(decideSecretaryStart(two, { claude: "login_needed", codex: "not_installed", gemini: "unknown" })).toEqual({ needs: { cli: "claude", reason: "login_needed" } });
    expect(decideSecretaryStart(trace({ opened: "claude", used: ["claude", "codex"] }), { claude: "login_needed", codex: "ready", gemini: "ready" }))
      .toEqual({ needs: { cli: "claude", reason: "login_needed", used: ["codex"], offer: ["gemini"] } });
    // Gemini 비서를 떠나 Claude 를 골랐다. Claude 가 안 된다고 말없이 Gemini 로 돌아가지 않는다.
    expect(decideSecretaryStart(trace({ talked: "gemini", saved: { enabled: true, cli: "claude" }, used: ["gemini"] }), { claude: "login_needed", gemini: "ready" }))
      .toEqual({ needs: { cli: "claude", reason: "login_needed", used: ["gemini"] } });
  });

  test("T9 어떤 형편에서도 쓴 적도 고른 적도 없는 AI 로는 시작하지 않는다", () => {
    const clis: CliProvider[] = ["gemini", "claude", "codex"], states: AiReadiness[] = ["ready", "not_installed", "login_needed", "unknown"];
    let seen = 0;
    for (let mask = 0; mask < 8; mask++) for (const chief of clis) for (const opened of [null, ...clis]) for (const saved of [null, ...clis.flatMap(cli => [off(cli), { enabled: true, cli }])])
      for (const gemini of states) for (const claude of states) for (const codex of states) {
        const used = clis.filter((_, i) => mask & (1 << i)), given = trace({ used, chief, opened, talked: opened ?? (mask & 1 ? "gemini" : null), saved }), result = decideSecretaryStart(given, { gemini, claude, codex });
        const known = new Set([...used, ...(opened ? [opened] : []), ...(saved && (saved.enabled || saved.cli !== "gemini") ? [saved.cli] : [])]);
        if (!known.size) known.add(chief); // 흔적이 하나도 없으면 만들 때 고른 총괄의 AI
        if ("start" in result) { if (!known.has(result.start)) throw new Error(JSON.stringify({ given, gemini, claude, codex, result })); seen++; }
        else for (const cli of result.needs.offer ?? []) if (known.has(cli)) throw new Error(`쓰던 AI 를 새 것처럼 보임: ${JSON.stringify({ given, result })}`);
        expect(allowedSecretaryAis(given).every(cli => known.has(cli))).toBe(true);
      }
    expect(seen).toBeGreaterThan(0);
  });

  test("DB 에서 흔적을 읽는다: 지금 세션과 지난 세션", () => {
    const t = old();
    expect(readSecretaryAiTrace(t.store, "shop")).toEqual({ opened: null, talked: null, saved: null, used: ["claude", "codex"], chief: "claude" });
    expect(readSecretaryAiTrace(t.store, "empty")).toEqual({ opened: null, talked: null, saved: null, used: [], chief: "claude" });
    t.db.query("INSERT INTO member_session_history (id, member_id, cli, session_id, generation, archived_at, reason) VALUES ('h', 'maker', 'gemini', 's', 0, ?, 'provider_switch')").run(new Date().toISOString());
    expect(readSecretaryAiTrace(t.store, "shop").used).toEqual(["gemini", "claude", "codex"]);
  });

  test("setup 은 문제가 있을 때만 셈한다", () => {
    const secretary = { cli: "claude" as const }, base = { secretary, open: false, starting: false, blocked: null, failures: 0 };
    expect(secretarySetup(base)).toBeUndefined();
    expect(secretarySetup({ ...base, secretary: null, starting: true })).toBeUndefined();
    expect(secretarySetup({ ...base, starting: true })).toEqual({ state: "starting", cli: "claude" });
    const blocked = { cli: "claude" as const, reason: "login_needed" as const, offer: ["gemini" as const] };
    expect(secretarySetup({ ...base, blocked })).toEqual({ state: "needs_ai", ...blocked });
    expect(secretarySetup({ ...base, failures: 2, error: "멈춤" })).toBeUndefined();
    expect(secretarySetup({ ...base, failures: 3, error: "멈춤" })).toEqual({ state: "failed", cli: "claude", error: "멈춤" });
    expect(secretarySetup({ ...base, failures: 3, open: true })).toBeUndefined();
    expect([undefined, { state: "starting" as const, cli: "claude" as const }, { state: "failed" as const, cli: "claude" as const }].map(secretarySilent)).toEqual([false, false, true]);
    expect([1, 2, 3, 4, 5, 9].map(setupRetryMs)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
  });
});

describe("실패해도 반만 바뀐 프로젝트는 없다", () => {
  test("T11 아홉 걸음 어디서 끊겨도 되돌아가고, 다시 하면 끝까지 된다", () => {
    for (let at = 1; at <= 9; at++) {
      const t = old(USED_OFF, { edit: (db, home) => {
        const path = join(home, "logo.png");
        writeFileSync(path, "그림");
        db.query("UPDATE messages SET attachments = replace(attachments, '/fixture/none/logo.png', ?) WHERE id = 'm_wait2'").run(path);
      } });
      const before = dump(t.db);
      const cut = t.adopt({ step: n => { if (n === at) throw new Error(`걸음 ${n}`); } });
      expect(cut.adopted).toEqual([]);
      expect(cut.failed.map(f => f.projectId)).toEqual(["shop", "blog", "empty"]);
      const { settings: now, ...rest } = dump(t.db), { settings: was, ...same } = before;
      expect(rest).toEqual(same);
      expect((now as { key: string }[]).filter(row => row.key !== "secretaryAdoptionFailed")).toEqual(was as { key: string }[]);
      // 새로 만들다 만 비서의 첨부 폴더도 남지 않는다(전부터 있던 비서의 것은 다음에 그대로 쓴다).
      expect(existsSync(join(t.home, "inbox")) ? readdirSync(join(t.home, "inbox")).filter(id => id !== "sec") : []).toEqual([]);
      expect(t.adopt()).toEqual({ adopted: ["shop", "blog", "empty"], failed: [] });
      expect(secretaries(t.store, "shop").map(m => m.id)).toEqual(["sec"]);
      expect(t.store.listPending("sec").map(d => d.refId)).toEqual(["m_wait1", "m_wait2"]);
      expect(t.db.query("SELECT COUNT(*) AS n FROM messages WHERE who = '가게 비서' AND kind = '알림'").get()).toEqual({ n: 1 });
      expect(adoptFailures(t.store)).toEqual({});
    }
  });

  test("T12 하나가 실패해도 나머지는 바뀌고, 실패한 곳은 총괄이 답하다가 뒤에 된다", () => {
    const t = old(), stop = { step: (_: number, id: string) => { if (id === "shop") throw new Error("막힘"); } };
    expect(t.adopt(stop)).toEqual({ adopted: ["blog", "empty"], failed: [{ projectId: "shop", error: "막힘" }] });
    expect(t.store.getOwnerFacing("shop")!.id).toBe("lead");
    expect(t.store.createMessage({ projectId: "shop", memberId: "lead", who: "가게 총괄", kind: "답변", body: "네" }).channel).toBeUndefined();
    expect(t.one("shop", "upgrade", stop)).toBe(false);
    expect(adoptFailures(t.store).shop).toMatchObject({ count: 2, error: "막힘" });
    expect(t.one("shop", "upgrade")).toBe(true);
    expect(t.store.getOwnerFacing("shop")!.kind).toBe("secretary");
    expect(adoptFailures(t.store)).toEqual({});
  });
});

describe("T15·T29 첫 인사와 안내 카드", () => {
  const push = (t: ReturnType<typeof open>) => t.db.query<{ source_key: string }, []>("SELECT source_key FROM push_events").all().map(r => r.source_key);
  test("인사는 프로젝트에 하나, 알림은 없다. 지난 대화가 없으면 인사도 없다", () => {
    const t = old();
    t.adopt();
    const secretary = t.store.getSecretary("shop")!, hello = greeting(t.store, "shop")!;
    expect(hello).toMatchObject({ memberId: secretary.id, who: "가게 비서", mine: false, textCode: "chat.secretary_arrived" });
    expect(hello.channel).toBeUndefined();
    expect(hello.body).toBe("안녕하세요, 이제부터 제가 말씀을 받을게요.\n하던 일은 그대로 이어지고 있어요. 답을 기다리는 결재가 1건 있어요.\n총괄과 나눈 대화는 이 메시지 위에 그대로 있어요. 총괄은 이제 PM으로 일을 나눠요.");
    expect(greeting(t.store, "blog")!.body).toBe("안녕하세요, 이제부터 제가 말씀을 받을게요.\n하던 일은 그대로 이어지고 있어요.\n앞서 나눈 대화는 이 메시지 위에 그대로 있어요.");
    expect(adoptionOf(t.store, "empty")!.greetingId).toBeNull();
    expect(t.db.query("SELECT COUNT(*) AS n FROM messages WHERE project_id = 'empty'").get()).toEqual({ n: 0 });
    expect(push(t)).toEqual([]);
    // 견주기: 같은 비서의 보통 글은 알린다.
    const said = t.store.createMessage({ projectId: "shop", memberId: secretary.id, who: secretary.name, kind: "답변", body: "네" });
    expect(push(t)).toEqual([`secretary:${said.id}`]);
  });

  test("영어로 보고받는 서버와 결재 수", () => {
    const t = old(V33, { edit: db => {
      db.query("INSERT INTO settings (key, value) VALUES ('reportLanguage', '\"en\"')").run();
      db.query("INSERT INTO decisions (id, project_id, member_id, who, title, status, created_at) VALUES ('c_two', 'shop', 'maker', '결제 담당', '이름', 'open', ?)").run(new Date().toISOString());
    } });
    t.adopt();
    expect(greeting(t.store, "shop")!.body).toBe("Hi, I'll be taking your messages from now on.\nEverything in progress is still going. 2 decisions are waiting for you.\nYour earlier chat with the lead is right above this. The lead is now the PM and hands out the work.");
  });

  test("카드는 업데이트로 처음 비서를 만난 서버에 한 번. 어디서 닫아도 다시 나오지 않는다", () => {
    const t = old();
    expect(secretaryIntroField(t.store)).toEqual({});
    t.adopt();
    expect(secretaryIntroField(t.store)).toEqual({ secretaryIntro: true });
    seeSecretaryIntro(t.store);
    expect(secretaryIntroField(t.store)).toEqual({});
    t.adopt();
    expect(secretaryIntroField(t.store)).toEqual({});
  });

  test("비서를 쓰다 끈 사람과 새 서버에는 카드가 없다", () => {
    const used = old(USED_OFF);
    used.adopt();
    expect(secretaryIntroField(used.store)).toEqual({});
    const home = realpathSync(mkdtempSync(join(tmpdir(), "iamceo-adopt-")));
    closers.push(() => rmSync(home, { recursive: true, force: true }));
    const fresh = open(home, join(home, "iamceo.db"));
    fresh.adopt();
    expect(setting(fresh.db, "secretaryIntro")).toEqual({ due: false, seenAt: null });
    expect(readdirSync(home).filter(name => name.includes("before-secretary"))).toEqual([]);
  });

  test("옮긴 프로젝트에 지난 대화가 하나도 없으면 카드도 없다. 대화가 있는 곳이 남았으면 그때 정한다", () => {
    const bare = old(V33, { edit: db => { db.query("DELETE FROM projects WHERE id IN ('shop', 'blog', 'old')").run(); } });
    expect(bare.adopt().adopted).toEqual(["empty"]);
    expect(secretaryIntroField(bare.store)).toEqual({});
    expect(setting(bare.db, "secretaryIntro")).toEqual({ due: false, seenAt: null });
    const later = old();
    later.adopt({ step: (_, id) => { if (id !== "empty") throw new Error("막힘"); } });
    expect(setting(later.db, "secretaryIntro")).toBeNull();
    expect(later.one("shop", "upgrade")).toBe(true);
    expect(secretaryIntroField(later.store)).toEqual({ secretaryIntro: true });
  });

  test("전환 도중에 꺼져도 다음 기동에 카드가 뜬다. 비서를 쓰던 사람은 그때도 뜨지 않는다", () => {
    for (const [shape, due] of [[V33, true], [USED_OFF, false]] as const) {
      // 몇 곳을 옮긴 뒤 카드를 정하기 전에 꺼진 서버: 기록은 남고 secretaryIntro 는 없다.
      const cut = old(shape);
      cut.adopt({ step: (_, id) => { if (id === "empty") throw new Error("막힘"); } });
      cut.db.query("DELETE FROM settings WHERE key = 'secretaryIntro'").run();
      expect(cut.adopt().adopted).toEqual(["empty"]);
      expect(setting(cut.db, "secretaryIntro")).toEqual({ due, seenAt: null });
      // 모두 옮긴 뒤에 꺼져 다음 기동에 옮길 것이 없어도 같다.
      cut.db.query("DELETE FROM settings WHERE key = 'secretaryIntro'").run();
      expect(cut.adopt().adopted).toEqual([]);
      expect(setting(cut.db, "secretaryIntro")).toEqual({ due, seenAt: null });
    }
  });

  test("실행을 꺼 둔 프로젝트에는 하던 일이 이어진다고 하지 않고, 시작하면 답한다고 알린다", () => {
    const t = old(V33, { edit: db => { db.query("UPDATE projects SET runner_enabled = 0 WHERE id = 'shop'").run(); } });
    t.adopt();
    expect(greeting(t.store, "shop")!.body).toContain("지금은 실행이 꺼져 있어요. 팀 화면에서 시작하면 제가 답할게요.");
    expect(greeting(t.store, "shop")!.body).not.toContain("이어지고 있어요");
    expect(greeting(t.store, "blog")!.body).toContain("하던 일은 그대로 이어지고 있어요.");
  });

  test("T16 보관한 프로젝트는 그대로 있다가 꺼내면 바뀐다. 카드는 없다", () => {
    const t = old(USED_OFF);
    t.adopt();
    expect(t.one("old", "unarchive")).toBe(true); // 아직 보관 중이면 할 일이 없다
    expect(t.store.secretaryModeOn("old")).toBe(false);
    t.store.patchProject("old", { archived: false });
    expect(t.one("old", "unarchive")).toBe(true);
    expect(adoptionOf(t.store, "old")).toMatchObject({ via: "unarchive", carried: [], backup: adoptionOf(t.store, "shop")!.backup });
    expect(greeting(t.store, "old")!.body).toBe("안녕하세요, 이제부터 제가 말씀을 받을게요.\n보관해 두신 내용은 모두 그대로예요.\n총괄과 나눈 대화는 이 메시지 위에 그대로 있어요. 총괄은 이제 PM으로 일을 나눠요.");
    expect(secretaryIntroField(t.store)).toEqual({});
  });
});

test("T17 비서를 쓰다 끈 사람: 같은 비서가 같은 AI·같은 세션으로 돌아와 꺼진 동안의 대화를 이어받는다", () => {
  const t = old(USED_OFF, { edit: db => { db.query("UPDATE members SET cli = 'gemini' WHERE id = 'maker'").run(); db.query("UPDATE settings SET value = replace(value, '\"claude\"', '\"gemini\"') WHERE key = 'secretaryMode'").run(); } });
  t.adopt();
  expect(secretaries(t.store, "shop")).toMatchObject([{ id: "sec", cli: "claude", sessionId: "session-sec", status: "asleep" }]);
  expect(t.store.getSecretaryMode("shop").cli).toBe("claude");
  expect(t.store.getContextState("sec")!.baseline).toEqual({ kept: 1 });
  expect(greeting(t.store, "shop")!.body).toStartWith("다시 인사드려요. 이제 모든 프로젝트에서 제가 말씀을 받아요.\n하던 일은");
  expect(adoptionOf(t.store, "shop")!.before).toEqual({ enabled: false, cli: "gemini", model: "sonnet" });
});

test("비서를 끈 채 다른 AI 로 바꿔 둔 사람: 고른 AI 로 새 세션을 열고 앞 세션은 보관한다", () => {
  const t = old(USED_OFF, { edit: db => {
    db.query("UPDATE members SET cli = 'gemini' WHERE id = 'sec'").run();
    db.query("UPDATE settings SET value = ? WHERE key = 'secretaryMode'").run(JSON.stringify({ shop: { enabled: false, cli: "claude" } }));
  } });
  t.adopt();
  expect(secretaries(t.store, "shop")).toMatchObject([{ id: "sec", cli: "claude", sessionId: null, status: "asleep" }]);
  expect(t.store.getSecretaryMode("shop")).toMatchObject({ enabled: true, cli: "claude" });
  expect(t.store.previousSessionFor("sec", "gemini")).toBe("session-sec");
  expect(decideSecretaryStart(readSecretaryAiTrace(t.store, "shop"), {})).toEqual({ start: "claude" });
});

test("바꾼 AI 로 열지 못한 채 끈 비서는 앞에서 쓰던 AI 의 세션으로 돌아온다", () => {
  const t = old(USED_OFF, { edit: db => {
    db.query("UPDATE members SET cli = 'gemini', session_id = NULL WHERE id = 'sec'").run();
    db.query("UPDATE settings SET value = ? WHERE key = 'secretaryMode'").run(JSON.stringify({ shop: { enabled: false, cli: "gemini" } }));
    insertRow(db, "member_session_history", { id: "h", member_id: "sec", cli: "claude", session_id: "session-before", generation: 0, archived_at: new Date().toISOString(), reason: "provider_switch" });
  } });
  t.adopt();
  expect(secretaries(t.store, "shop")).toMatchObject([{ id: "sec", cli: "claude", sessionId: "session-before" }]);
});

test("처음 값: 먼저 말 걸기는 끄고 커밋은 묻는다. 고른 값은 둔다", () => {
  const t = old(V33, { edit: db => { db.query("INSERT INTO settings (key, value) VALUES ('projectFlow', ?)").run(JSON.stringify({ blog: { briefing: true, programs: false }, hq: { interject: false } })); } });
  t.adopt();
  expect(setting(t.db, "projectFlow")).toEqual({ shop: { briefing: false, suggestions: false, commitWithoutAsking: false }, blog: { briefing: true, suggestions: false, commitWithoutAsking: false, programs: false },
    empty: { briefing: false, suggestions: false, commitWithoutAsking: false }, hq: { interject: false } });
  expect(t.store.requireProject("shop").flow).toMatchObject({ interject: true, checkpoints: true, programs: true, briefing: false, suggestions: false });
});

test("비서를 끈 뒤 열린 채 남은 소식 묶음: 하루 넘은 것은 전하지 않고 닫는다. 방금 것은 그대로 전한다", () => {
  for (const [hours, state] of [[9 * 24, "sent"], [25, "sent"], [1, "open"]] as const) {
    const at = new Date(Date.now() - hours * 3_600_000).toISOString();
    const t = old(USED_OFF, { edit: db => {
      db.query("DELETE FROM owner_digests WHERE project_id = 'shop'").run();
      insertRow(db, "owner_digests", { id: "left", project_id: "shop", state: "open", opened_at: at, sent_at: null, delivery_id: null });
      insertRow(db, "owner_digest_items", { digest_id: "left", seq: 1, kind: "done", wake: 1, text: "결제 화면을 고쳤습니다", created_at: at });
    } });
    t.adopt();
    expect(t.db.query("SELECT state, delivery_id FROM owner_digests WHERE id = 'left'").get()).toEqual({ state, delivery_id: null });
    expect(t.db.query("SELECT COUNT(*) AS n FROM owner_digest_items WHERE digest_id = 'left'").get()).toEqual({ n: 1 });
  }
});

describe("T30 전환 앞의 사본", () => {
  test("첫 사본이 실패하면 나머지는 해 보지 않고, 자리가 나면 여럿을 옮겨도 사본은 하나다", () => {
    const t = old(), all = ["shop", "blog", "empty"], locked = join(t.home, "locked"), baks = () => readdirSync(t.home).filter(name => name.includes("before-secretary"));
    mkdirSync(locked);
    writeFileSync(join(locked, "iamceo.db"), "");
    const some = (dbPath: string) => adoptSome({ store: t.store, home: t.home, dbPath, always: true }, all, "upgrade");
    chmodSync(locked, 0o500);
    try { expect(some(join(locked, "iamceo.db"))).toEqual([]); } finally { chmodSync(locked, 0o700); }
    expect(Object.keys(adoptFailures(t.store)).sort()).toEqual([...all].sort());
    expect(baks()).toEqual([]);
    expect(some(t.path)).toEqual(all);
    expect(baks()).toHaveLength(1);
    expect(new Set(all.map(id => adoptionOf(t.store, id)!.backup))).toEqual(new Set(baks()));
    expect(adoptFailures(t.store)).toEqual({});
  });

  const files = (home: string, part: string) => readdirSync(home).filter(name => name.includes(part));
  test("이번 이주의 사본을 이어 붙여 지키고, 이주 전 사본이 지워져도 남는다. 기한은 저장소 정리가 본다(old-db-copies.test.ts)", () => {
    const t = old();
    t.adopt();
    const { backup } = adoptionOf(t.store, "shop")!, [migrated] = files(t.home, ".pre-v");
    expect(files(t.home, "before-secretary")).toEqual([backup!]);
    expect(statSync(join(t.home, backup!)).ino).toBe(statSync(join(t.home, migrated!)).ino);
    rmSync(join(t.home, migrated!));
    for (let i = 0; i < 3; i++) open(t.home, t.path).adopt();
    expect(files(t.home, "before-secretary")).toEqual([backup!]);
    // 정상 백업이 있는지 보지 않고 기동만으로 지우지 않는다.
    t.adopt({ now: () => Date.now() + 91 * 86_400_000 });
    expect(files(t.home, "before-secretary")).toEqual([backup!]);
  });

  test("이번에 이주하지 않았으면 새로 만든다", () => {
    const t = old();
    const again = open(t.home, t.path); // 두 번째로 열면 이주가 없다
    again.adopt({ dbPath: t.path });
    const backup = adoptionOf(again.store, "shop")!.backup!;
    expect(statSync(join(t.home, backup)).nlink).toBe(1);
    expect(statSync(join(t.home, backup)).mode & 0o777).toBe(0o600);
    const copy = openDb(join(t.home, backup));
    try { expect(copy.query("SELECT COUNT(*) AS n FROM members WHERE kind = 'secretary'").get()).toEqual({ n: 0 }); } finally { copy.close(); }
  });

  test("다시 하는 때에만 앞의 사본을 쓴다. 되돌아갔다 온 사람에게는 새로 만든다", () => {
    const t = old(), stop = { step: () => { throw new Error("막힘"); } };
    t.adopt(stop);
    const { backup } = adoptFailures(t.store).shop!;
    const again = open(t.home, t.path);
    again.adopt();
    expect(adoptionOf(again.store, "shop")!.backup).toBe(backup!);
    // 판을 내려 비서를 끄고 쓰다가 다시 올렸다.
    again.store.setSecretaryMode("shop", { enabled: false });
    const said = again.store.createMessage({ projectId: "shop", mine: true, kind: "나", body: "그 사이에 쓴 글" });
    const back = open(t.home, t.path);
    back.adopt();
    const fresh = adoptionOf(back.store, "shop")!.backup!;
    expect(fresh).not.toBe(backup!);
    const copy = openDb(join(t.home, fresh));
    try { expect(copy.query("SELECT body FROM messages WHERE id = ?").get(said.id)).toEqual({ body: "그 사이에 쓴 글" }); } finally { copy.close(); }
  });

  test("사본을 만들지 못하면 바꾸지 않고, 까닭을 프로젝트마다 남겨 다시 할 곳을 안다", () => {
    const t = old(), locked = join(t.home, "locked"), { settings: _was, ...before } = dump(t.db);
    mkdirSync(locked);
    writeFileSync(join(locked, "iamceo.db"), "");
    chmodSync(locked, 0o500);
    try {
      const result = t.adopt({ dbPath: join(locked, "iamceo.db") } as Partial<AdoptPort>);
      expect(result).toMatchObject({ adopted: [], backupError: expect.any(String) });
      expect(result.failed.map(f => f.projectId)).toEqual(["shop", "blog", "empty"]);
    } finally { chmodSync(locked, 0o700); }
    const { settings: _now, ...after } = dump(t.db);
    expect(after).toEqual(before);
    expect(adoptFailures(t.store).shop).toMatchObject({ count: 1, error: expect.any(String) });
    expect(waitingAdoption(t.store, true)).toEqual(["shop", "blog", "empty"]);
    expect(waitingAdoption(t.store, false)).toEqual([]);
    expect(t.one("shop", "upgrade")).toBe(true);
    expect(waitingAdoption(t.store, true)).toEqual(["blog", "empty"]);
  });
});

test("T13 미리 띄우기: 최근에 말한 곳부터 많아야 셋, 하나씩. 실패는 넘어간다", async () => {
  const f = orchestrated(), now = Date.now();
  const ids = [1, 2, 3, 4, 5, 6].map(n => {
    const { id } = f.store.createProject({ name: `곳 ${n}`, cwd: f.work, runnerEnabled: n !== 5 });
    f.store.setSecretaryMode(id, { enabled: true, cli: "claude" });
    f.store.createMember({ projectId: id, kind: "secretary", handle: "secretary", name: "비서" });
    f.store.createMessage({ projectId: id, mine: true, kind: "나", body: "글", at: new Date(now - (n === 6 ? 8 * 86_400_000 : n * 3_600_000)).toISOString() });
    return id;
  });
  expect(warmOrder(f.store, [...ids].reverse(), now)).toEqual(ids.slice(0, 3));
  const events: string[] = [];
  await warmSecretaries(ids.slice(0, 3), { skip: id => id === ids[1], start: async id => { events.push(`시작 ${ids.indexOf(id)}`); await Bun.sleep(1); events.push(`끝 ${ids.indexOf(id)}`); if (id === ids[0]) throw new Error("못 띄움"); } });
  expect(events).toEqual(["시작 0", "끝 0", "시작 2", "끝 2"]);
  // 세션이 열린 비서는 다시 띄울 것이 없다.
  f.store.patchMember(f.store.getSecretary(ids[0]!)!.id, { sessionId: "열림" });
  expect(warmOrder(f.store, ids, now)).toEqual(ids.slice(1, 4));
});

// 표의 나머지: T9·T10·T19(conductor.extra.md)·T21·T23·T25 는 secretary-setup.test.ts, T20 은 compat-decoders.test.ts 와 견본 samples/secretary-v040(scripts/check.sh compat),
// T22 는 lifecycle-upgrade.test.ts, 옮기는 때와 그 뒤의 흐름은 secretary-adopt-flow.test.ts 가 본다.
