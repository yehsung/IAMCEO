// 0.3.5 T14: 자동 검사의 새 표 어디에도 대표 원문이 없다(자리와 지문만). PM 이 붙인 이름, 직원이 쓴 까닭은 보고 글과 같이 다루므로 뺀다.
// 글은 모두 지어낸 문장이다.
import { afterEach, expect, test } from "bun:test";
import { checksBook, textHash } from "../server/checks/book.ts";
import { Bus } from "../server/bus.ts";
import { CHECKS_SCHEMA, openDb } from "../server/db.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { Store } from "../server/store.ts";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const OWNER = "저희 서비스는 문제를 풀며 배우는 앱입니다. 그리고 여름 할인 문구를 봄 할인으로 바꿔 줘";
const NOTE = "비밀 접속 글은 hunter2-example 이니 화면에서 빼 줘";
const TABLES = CHECKS_SCHEMA.flatMap(sql => /CREATE TABLE IF NOT EXISTS (\S+)/.exec(sql)?.[1] ?? []);

/** 새 표의 모든 글자 칸. */
function everything(db: ReturnType<typeof openDb>): string {
  return TABLES.flatMap(table => (db.query(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]).flatMap(row => Object.values(row).map(String))).join("\n");
}
/** 대표 글에서 글자 6개가 이어진 모든 토막. */
const scraps = (text: string) => Array.from({ length: text.length - 5 }, (_, i) => text.slice(i, i + 6));

test("항목·지킬 글·풀린 곳·검사 기록을 모두 적어도 대표 원문은 남지 않는다", () => {
  const db = openDb(":memory:"); closers.push(() => db.close());
  const store = new Store(db, new Bus()), checks = checksBook(store);
  store.patchSettings({ checks: { items: "on", text: "on" } });
  const project = store.createProject({ name: "시범 웹", cwd: "/private/tmp/iamceo-checks-privacy" });
  const pm = store.createMember({ projectId: project.id, handle: "lead", name: "총괄", kind: "conductor" }), worker = store.createMember({ projectId: project.id, handle: "a", name: "가", kind: "worker" });
  const message = store.createMessage({ projectId: project.id, mine: true, kind: "지시", body: OWNER }).id;
  const decision = store.createDecision({ projectId: project.id, memberId: pm.id, who: "총괄", title: "고를 것", options: [{ k: "a", label: "가" }] });
  db.query("UPDATE decisions SET note = ? WHERE id = ?").run(NOTE, decision.id);
  const requestId = secretaryBook(store).insertRequest({ projectId: project.id, sourceMessageIds: [message], secretaryId: null, pmId: pm.id, summary: "글 고치기", quote: OWNER, note: null, recordMessageId: null, deliveryId: null });

  checks.addSource({ projectId: project.id, requestId, sourceKind: "message", sourceId: message, body: OWNER, attachments: [{ id: "att_1" }] });
  checks.addSource({ projectId: project.id, requestId, sourceKind: "decision_note", sourceId: decision.id, body: NOTE });
  const cut = OWNER.indexOf("그리고"), base = { projectId: project.id, requestId, sourceKind: "message" as const, sourceId: message };
  const item = checks.split({ ...base, range: { start: cut, end: OWNER.length }, text: "할인 이름" })!.item;
  checks.skip({ ...base, range: { start: 0, end: cut }, note: "소개", by: pm.id });
  checks.assign([item.id], { deliveryId: "del_1", memberId: worker.id });
  checks.recordAnswers({ memberId: worker.id, deliveryIds: ["del_1"], reportMessageId: null, answers: [{ itemId: item.id, state: "not_done", note: "자료 없음" }] });
  const { keep } = checks.addKeep({ projectId: project.id, sourceKind: "message", sourceId: message, body: OWNER, kind: "full", range: { start: 0, end: OWNER.length }, addedBy: "server" });
  checks.addWaiver({ keepId: keep.id, piece: { start: 0, end: 10 }, nowHash: textHash(OWNER), sourceKind: "decision_note", sourceId: decision.id, quote: { start: 0, end: 12 }, memberId: worker.id });
  // 부르는 쪽이 실수로 글을 넣어도 기록에는 남지 않는다.
  checks.record({ projectId: project.id, mode: "watch", place: "post", result: "broken", code: OWNER, detail: { missing: [{ start: 0, end: 10, was: OWNER }], note: NOTE, [NOTE]: 1, itemIds: [item.id], count: 2, same: false } });
  checks.noteReturned({ projectId: project.id, mode: "on", place: "post", attemptHash: textHash(NOTE), detail: { now: OWNER } }, { itemIds: [item.id], keepIds: [keep.id] });

  // 모든 표에 줄이 있어야 뜻이 있다(세션 모양 표는 따로 적는다).
  checks.noteToolShape(worker.id, "checks1");
  for (const table of TABLES) expect([table, (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n > 0]).toEqual([table, true]);
  const stored = everything(db);
  for (const scrap of [...scraps(OWNER), ...scraps(NOTE)]) if (stored.includes(scrap)) throw new Error(`새 표에 대표 글이 남았습니다: ${scrap}`);
  expect(checks.runs(project.id).find(r => r.result === "broken")).toMatchObject({ code: "글", detail: { missing: [{ start: 0, end: 10, was: "글" }], note: "글", itemIds: [item.id], count: 2, same: false } });
  // 자리만으로 원문을 다시 읽을 수 있다.
  expect(checks.quoteOf(checks.item(item.id)!)).toBe(OWNER.slice(cut));
});
