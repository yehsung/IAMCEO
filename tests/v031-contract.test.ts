// 0.3.1 계약(.pumasi/secretary/SPEC-0.3.1.md §8-0): 다른 담당이 쓸 자리만 만든 단계의 시험.
// - openDb 가 0.3.1 ensure 열을 더한다(판 번호 그대로).
// - 행 → 객체 변환은 새 칸을 값이 있을 때만 싣는다(값이 없으면 0.3.0 응답과 열쇠까지 같다).
// - 비서 모드 설정은 model·effort 를 고른 적이 있을 때만 싣고, 모드를 켜고 꺼도 그 값을 지킨다.
// - capabilities 의 세 표지(decisionRecord·decisionReanswer·secretaryChat)는 계약 단계에서 자리만 두었고, 0.3.1 S3 가 기능과 함께 true 로 켰다(tests/http.test.ts·api-compatibility.test.ts).
// 견본 글은 모두 지어낸 것이다.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Bus } from "../server/bus.ts";
import { openDb } from "../server/db.ts";
import { ownerRulesList, projectRules } from "../server/project-rules.ts";
import { secretaryBook } from "../server/secretary-book.ts";
import { Store } from "../server/store.ts";
import { createIsolatedRuntime } from "./fixtures/isolated-runtime.ts";

const cleanups: (() => Promise<void>)[] = [];
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });

function fixture() {
  const runtime = createIsolatedRuntime();
  const db = openDb(join(runtime.paths.iamceoHome, "test.db"));
  const store = new Store(db, new Bus());
  cleanups.push(async () => { db.close(); await runtime.stop(); });
  const project = store.createProject({ name: "계약 시험", cwd: runtime.paths.work });
  const lead = store.createMember({ projectId: project.id, handle: "lead", name: "계약 시험 총괄", kind: "conductor" });
  return { db, store, project, lead };
}

const columns = (db: ReturnType<typeof openDb>, table: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map(c => c.name);

describe("0.3.1 계약", () => {
  test("openDb 가 0.3.1 열을 더한다(글·결재·요청·결정 기록)", () => {
    const { db } = fixture();
    expect(columns(db, "messages")).toEqual(expect.arrayContaining(["reply_to", "choices_json", "memory_json"]));
    expect(columns(db, "decisions")).toEqual(expect.arrayContaining(["previous_answer_json", "reanswered_at"]));
    expect(columns(db, "owner_requests")).toEqual(expect.arrayContaining(["reply_message_id", "result_message_id", "amended_at"]));
    expect(columns(db, "project_rules")).toEqual(expect.arrayContaining(["request_id", "added_via"]));
  });

  test("글: 값이 없으면 0.3.0 과 같은 열쇠, 비서 덧칸은 준 글에만 실린다. 깨진 값은 칸을 뺀다", () => {
    const { db, store, project, lead } = fixture();
    const plain = store.createMessage({ projectId: project.id, memberId: lead.id, who: lead.name, kind: "답변", body: "확인했어요" });
    expect(["replyTo", "choices", "memory"].filter(key => key in plain)).toEqual([]);
    expect(["replyTo", "choices", "memory"].filter(key => key in store.getMessage(plain.id)!)).toEqual([]);
    const reply = store.createMessage({ projectId: project.id, memberId: lead.id, who: lead.name, kind: "답변", body: "어느 쪽으로 할까요?",
      replyTo: "msg_owner0001", choices: ["가 안", "나 안"], memory: { ruleId: "r_rule00001", text: "배포는 금요일에 하지 않는다" } });
    expect(reply).toMatchObject({ replyTo: "msg_owner0001", choices: ["가 안", "나 안"], memory: { ruleId: "r_rule00001", text: "배포는 금요일에 하지 않는다" } });
    expect(store.getMessage(reply.id)).toMatchObject({ replyTo: "msg_owner0001", choices: ["가 안", "나 안"] });
    // 빈 단추 목록·깨진 JSON·모양이 어긋난 기억은 싣지 않는다(글 자체는 그대로 읽힌다).
    db.query("UPDATE messages SET choices_json = ?, memory_json = ? WHERE id = ?").run("[]", "{\"ruleId\":3}", reply.id);
    const empty = store.getMessage(reply.id)!;
    expect(empty.choices).toBeUndefined();
    expect(empty.memory).toBeUndefined();
    db.query("UPDATE messages SET choices_json = ?, memory_json = ? WHERE id = ?").run("[깨짐", "깨짐", reply.id);
    const broken = store.getMessage(reply.id)!;
    expect(broken.body).toBe("어느 쪽으로 할까요?");
    expect(broken.choices).toBeUndefined();
    expect(broken.memory).toBeUndefined();
    expect(broken.replyTo).toBe("msg_owner0001");
  });

  test("결재: previous_answer_json 은 앱에 싣는 칸만 골라 previousAnswer 로, 없거나 어긋나면 칸이 없다", () => {
    const { db, store, project, lead } = fixture();
    const decision = store.createDecision({ projectId: project.id, memberId: lead.id, who: lead.name, title: "배포 시각", options: [{ k: "a", label: "오늘" }, { k: "b", label: "내일" }] });
    expect("previousAnswer" in store.getDecision(decision.id)!).toBe(false);
    expect("reanswerableUntil" in store.getDecision(decision.id)!).toBe(false);
    db.query("UPDATE decisions SET previous_answer_json = ? WHERE id = ?").run(JSON.stringify({
      choice: "a", note: null, answeredBy: "secretary", answeredAt: "2026-12-21T01:00:00.000Z", sourceMessageId: "msg_owner0001", quote: "오늘 해",
      batch: false, answeredByMember: "m_secretary", status: "delivered", deliveredAt: "2026-12-21T01:00:02.000Z",
    }), decision.id);
    expect(store.getDecision(decision.id)!.previousAnswer).toEqual({ choice: "a", note: null, answeredBy: "secretary", answeredAt: "2026-12-21T01:00:00.000Z", sourceMessageId: "msg_owner0001", quote: "오늘 해" });
    db.query("UPDATE decisions SET previous_answer_json = ? WHERE id = ?").run("{깨짐", decision.id);
    expect(store.getDecision(decision.id)!.previousAnswer).toBeUndefined();
  });

  test("요청: replyMessageId·resultMessageId·amendedAt 은 값이 있을 때만 싣는다", () => {
    const { db, store, project, lead } = fixture();
    const owner = store.createMessage({ projectId: project.id, mine: true, who: "나", kind: "나", body: "사이트 첫 화면 문구를 고쳐 줘" });
    const book = secretaryBook(store);
    const id = book.insertRequest({ projectId: project.id, sourceMessageIds: [owner.id], secretaryId: null, pmId: lead.id, summary: "첫 화면 문구", quote: owner.body, note: null, recordMessageId: null, deliveryId: null });
    const before = book.request(id)!;
    expect(["replyMessageId", "resultMessageId", "amendedAt"].filter(key => key in before)).toEqual([]);
    db.query("UPDATE owner_requests SET reply_message_id = ?, result_message_id = ?, amended_at = ? WHERE id = ?").run("msg_reply0001", "msg_done00001", "2026-12-21T02:00:00.000Z", id);
    // 0.3.1(S1 R2): resultMessageId 는 끝났거나(done) 막힌(blocked) 요청에만 싣는다(열린·취소한 요청은 결과가 없다).
    expect(book.request(id)).toMatchObject({ replyMessageId: "msg_reply0001", amendedAt: "2026-12-21T02:00:00.000Z" });
    expect("resultMessageId" in book.request(id)!).toBe(false);
    db.query("UPDATE owner_requests SET stage = 'done' WHERE id = ?").run(id);
    expect(book.request(id)).toMatchObject({ resultMessageId: "msg_done00001" });
  });

  test("결정 기록: ownerWritten·requestId 는 값이 있을 때만 응답·내보내기에 싣는다", () => {
    const { db, store, project } = fixture();
    const rule = store.transaction(() => projectRules(store).add({ projectId: project.id, text: "배포는 금요일에 하지 않는다", quote: "금요일엔 배포하지 마", source: { id: project.id, text: "금요일엔 배포하지 마" }, addedBy: "총괄" }));
    const listed = ownerRulesList(store, project.id).rules[0]!;
    expect(["ownerWritten", "requestId"].filter(key => key in listed)).toEqual([]);
    expect(Object.keys(projectRules(store).exportRows(project.id)[0]!)).not.toContain("added_via");
    db.query("UPDATE project_rules SET added_via = 'owner_app', request_id = 'rq_request001' WHERE id = ?").run(rule.id);
    expect(ownerRulesList(store, project.id).rules[0]).toMatchObject({ ownerWritten: true, requestId: "rq_request001" });
    expect(projectRules(store).exportRows(project.id)[0]).toMatchObject({ added_via: "owner_app", request_id: "rq_request001" });
  });

  test("비서 모드 설정: model·effort 는 고른 적이 있을 때만, 모드를 켜고 꺼도 지키고, null 이면 서버 기본으로 돌린다", () => {
    const { store, project } = fixture();
    expect(store.getSecretaryMode(project.id)).toEqual({ enabled: false, cli: "gemini" });
    expect(store.setSecretaryMode(project.id, { enabled: true })).toEqual({ enabled: true, cli: "gemini" });
    expect(store.setSecretaryMode(project.id, { model: "gemini-test-model", effort: "low" })).toEqual({ enabled: true, cli: "gemini", model: "gemini-test-model", effort: "low" });
    expect(store.setSecretaryMode(project.id, { enabled: false })).toEqual({ enabled: false, cli: "gemini", model: "gemini-test-model", effort: "low" });
    expect(store.setSecretaryMode(project.id, { model: null })).toEqual({ enabled: false, cli: "gemini", effort: "low" });
    expect(store.getSecretaryMode(project.id)).toEqual({ enabled: false, cli: "gemini", effort: "low" });
  });
});
