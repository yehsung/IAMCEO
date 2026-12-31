// 0.5.1 보류의 흐름: 대표가 "나중에 해"라고 한 일을 미루고(request 도구 hold), 미룬 동안 아무도 시작시키지 않다가, "다시 시작해"면(resume) 이어서 하게 한다.
// 장부와 화면에 싣는 칸은 tests/request-holds.test.ts 가 본다. 틀은 tests/request-tasks-fixture.ts. 대표 글은 모두 지어낸 문장이다.
import { describe, expect, test } from "bun:test";
import type { Member } from "../shared/types.ts";
import { looseRequestItems } from "../server/agent-tools.ts";
import { heldLine } from "../server/flows/request-hold.ts";
import { quietFor, unmerged } from "../server/opener-signals.ts";
import { liveHolds } from "../server/request-holds.ts";
import { boardDigest } from "../server/secretary-conversation.ts";
import { noteOffered } from "../server/wait-book.ts";
import { waits } from "../server/waits.ts";
import { assigned, checksOn, type Checks, type Mode, news, ok, refused, rest } from "./checks-fixture.ts";
import { later, movingClock, skip } from "./fixtures/waits.ts";
import { agrees, amended, asked, COLOR, current, handed, MAIL, PAY, rows, seen, split, THREE, three } from "./request-tasks-fixture.ts";
import { ownerSays, until, withWorker } from "./secretary-fixture.ts";

movingClock();
const SLOW = 40_000, ONE = "환불 버튼을 넣어 주세요", SPOKE = "네, 그렇게 할게요.";
const START = "다시 시작해", LATER = "이건 나중에 해";

/** 대표가 말하고 비서가 request 를 부른다. */
async function ask(t: Checks, action: string, id: string | null, body: string, args: Record<string, unknown> = {}) {
  await rest(t, t.secretary);
  const said = await ownerSays(t, body);
  return t.call(t.secretary, "request", { action, ...(id ? { request_id: id } : {}), source_message_ids: [said.id], reply: SPOKE, ...args });
}
const hold = async (t: Checks, id: string, tasks: string[] = [], args: Record<string, unknown> = {}) => ok(ask(t, "hold", id, LATER, { ...(tasks.length ? { tasks } : {}), ...args }));
const resume = async (t: Checks, id: string, tasks: string[] = []) => ok(ask(t, "resume", id, START, tasks.length ? { tasks } : {}));
/** 줄마다 진행 중(open)·보류(held)·막힘(blocked)·끝남(done)·취소(cancelled) 가운데 무엇인가. */
const where = (t: Checks, id: string) => rows(t, id).map(r => r.cancelled ? "cancelled" : r.state === "done" || r.state === "answered" ? "done" : r.blocked || r.state === "not_done" ? "blocked" : r.hold ? "held" : "open");
const give = (t: Checks, args: Record<string, unknown>, to: Member = t.worker) => t.call(t.pm, "team_assign", { member: to.handle, text: "할 일", ...args });
const finish = async (t: Checks, id: string, args: Record<string, unknown> = {}) => t.call(t.pm, "owner_notify", { kind: "완료", title: "끝났습니다", request_id: id, ...args });
const report = async (t: Checks, member: Member, results: { item: string; state: string; note?: string }[], kind = "완료") => { await ok(t.call(member, "post", { kind, title: "했습니다", ...(results.length ? { results: results.map(r => ({ ...(r.state === "done" ? { ref: "8f3a2c1" } : {}), ...r })) } : {}) })); await rest(t, member); };
/** 미룬 것이 바꾸었을 표와 글. */
const state = (t: Checks) => JSON.stringify([t.db.query("SELECT * FROM request_items ORDER BY id").all(), t.db.query("SELECT request_id, item_id, note, ended_at FROM request_holds ORDER BY rowid").all(),
  t.store.listDeliveries(t.project.id).filter(d => d.memberId === t.pm.id && d.kind === "request").length, t.store.listMessages(t.project.id).filter(m => m.memberId === t.secretary.id && !m.channel).length]);
const texts = (t: Checks, member: Member, part: string) => t.runner.textsTo(member.id).filter(x => x.includes(part)).length;

describe("미루기와 다시 시작", () => {
  test("일 하나: 그 줄만 이유와 함께 보류로 가고, 다시 시작하면 진행 중이다. PM 은 무엇을 하지 말고 무엇을 다시 할지 받는다", async () => {
    const { t, id, color, pay, mail, row } = await three();
    const reply = await hold(t, id, ["안내 메일"], { note: "명절 지나고" });
    expect(reply).toContain(`보류했습니다: 「${MAIL.text}」. PM 에게 알렸습니다`);
    expect([where(t, id), row(mail).hold?.text, row(mail).hold?.by]).toEqual([["open", "open", "held"], "명절 지나고", "owner"]);
    const told = handed(t, id).at(-1)!;
    expect(told.split("\n")[0]).toBe(`[비서 요청 #${id} 보류] ${current(t, id).summary}`);
    expect(told).toContain(LATER);
    expect(told).toContain(`보류한 일(맡기지 않는다):\n- ${mail} ${MAIL.text}`);
    expect(told).not.toContain(color);
    agrees(t);
    // 같은 말을 또 하면 바꿀 것이 없다. 이유가 새로 왔으면 이유만 고친다.
    const count = handed(t, id).length;
    expect(await hold(t, id, [mail], { note: "새해에" })).toContain("이미 보류해 두었습니다");
    expect([row(mail).hold?.text, handed(t, id).length]).toEqual(["새해에", count]);
    const again = await resume(t, id, [MAIL.text]);
    expect(again).toContain(`다시 시작하게 했습니다: 「${MAIL.text}」`);
    expect(where(t, id)).toEqual(["open", "open", "open"]);
    expect(row(mail).askedAt! > row(pay).askedAt!).toBe(true);
    const back = handed(t, id).at(-1)!;
    expect(back.split("\n")[0]).toBe(`[비서 요청 #${id} 다시 시작] ${current(t, id).summary}`);
    expect(back).toContain(`다시 시작할 일:\n- ${mail} ${MAIL.text}`);
    agrees(t);
  }, SLOW);

  test("요청 전체를 미루고 다시 시작한다. 하나만 다시 시작하면 나머지는 보류다", async () => {
    const { t, id, pay } = await three();
    await hold(t, id);
    expect(where(t, id)).toEqual(["held", "held", "held"]);
    agrees(t);
    await resume(t, id, [pay]);
    expect(where(t, id)).toEqual(["held", "open", "held"]);
    // 고르지 않으면 보류한 일 모두다.
    await resume(t, id);
    expect(where(t, id)).toEqual(["open", "open", "open"]);
    expect(liveHolds(t.store, id)).toEqual([]);
  }, SLOW);

  test("나누지 않은 요청과, 일을 나눠 적지 않는 프로젝트의 요청도 통째로 미루고 다시 시작한다", async () => {
    for (const items of ["on", "off"] as Mode[]) {
      const t = await checksOn({ items }), { id } = await asked(t, ONE);
      await hold(t, id, ["환불 버튼"], { note: "다음 달에" });
      expect([items, seen(t, id).hold?.text, seen(t, id).hold?.by]).toEqual([items, "다음 달에", "owner"]);
      agrees(t);
      await resume(t, id);
      expect([items, seen(t, id).hold]).toEqual([items, undefined]);
      expect(handed(t, id).at(-1)).toContain("다시 시작]");
      agrees(t);
    }
  }, SLOW);

  test("끝난 요청은 미루지도 다시 시작하지도 못한다. 남의 말이나 앞의 말로도 못 한다", async () => {
    const t = await checksOn({ items: "off" }), { id, said } = await asked(t, ONE);
    expect((await t.call(t.secretary, "request", { action: "hold", request_id: id, source_message_ids: ["msg_none"], reply: SPOKE })).isError).toBe(true);
    await ok(finish(t, id));
    for (const action of ["hold", "resume"]) expect(await refused(ask(t, action, id, action === "hold" ? LATER : START))).toMatch(/이미 끝난 요청/);
    expect(said.id).toMatch(/^msg_/);
  }, SLOW);
});

describe("어느 일인지 모르면 바꾸지 않는다", () => {
  test("이름이 둘에 맞거나 없거나 이미 끝난 일이면 목록을 돌려주고, 표도 전달도 대표 글도 그대로다", async () => {
    const { t, id, color, pay, mail } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await report(t, t.worker, [{ item: color, state: "done", note: "바꿨습니다" }]);
    const before = state(t);
    // '기' 는 여러 이름에 든 글자다.
    for (const [name, why] of [["기", "어느 일인지 정하지 못했습니다"], ["지도 넣기", "어느 일인지 정하지 못했습니다"], [COLOR.text, "이미 끝난 일이라"]] as const) {
      const reply = await refused(ask(t, "hold", id, LATER, { tasks: [name, mail] }));
      expect(reply).toContain(why);
      for (const one of [color, pay, mail]) expect(reply).toContain(one);
    }
    expect(state(t)).toBe(before);
  }, SLOW);

  test("나누지 않은 요청의 일부는 시킨 일을 모두 적어 나누며 그 일만 미룬다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE), before = state(t);
    expect(await refused(ask(t, "hold", id, LATER, { tasks: ["안내 메일"] }))).toContain("later:true");
    expect(await refused(ask(t, "hold", id, LATER, { items: [COLOR, PAY, MAIL] }))).toContain("later:true");
    expect(await refused(ask(t, "hold", id, LATER, { items: [COLOR, PAY, { text: "약도", quote: "약도를 넣어 줘", later: true }] }))).toContain("「약도」");
    expect(state(t)).toBe(before);
    await hold(t, id, [], { items: [COLOR, PAY, { ...MAIL, later: true }] });
    expect(rows(t, id).map(r => [r.text, r.hold?.by])).toEqual([[COLOR.text, undefined], [PAY.text, undefined], [MAIL.text, "owner"]]);
    agrees(t);
    // 이미 나뉜 요청에 items 로 적어도 그 일의 이름으로 읽는다.
    await hold(t, id, [], { items: [COLOR, { ...PAY, later: true }] });
    expect(where(t, id)).toEqual(["open", "held", "held"]);
  }, SLOW);

  test("시킨 말이 여럿인 통째를 미룬 뒤 새 일을 덧붙여도 보류한 줄이 남는다. PM 이 나누면 조각마다 보류를 잇는다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE);
    await hold(t, id, [], { note: "명절 지나고" });
    expect(seen(t, id).hold?.text).toBe("명절 지나고");
    await amended(t, id, "약관도 다듬어 줘");
    expect(where(t, id)).toEqual(["held", "open"]);
    agrees(t);
    await split(t, id, COLOR, PAY);
    expect(rows(t, id).filter(r => r.hold).map(r => [r.text, r.hold!.text])).toEqual([[COLOR.text, "명절 지나고"], [PAY.text, "명절 지나고"]]);
    agrees(t);
  }, SLOW);

  test("통째로 미룬 요청에 사정만 덧붙이면 보류를 잇고 PM 을 깨우지 않는다", async () => {
    const t = await checksOn(), { id } = await asked(t, ONE);
    await hold(t, id);
    await rest(t, t.pm);
    const reply = await ok(ask(t, "amend", id, "참고로 이번 명절은 사흘이야"));
    expect(reply).toContain("덧붙인 말을 보류로 적었습니다");
    expect(!!seen(t, id).hold || where(t, id).every(x => x === "held")).toBe(true);
    expect(t.store.listDeliveries(t.project.id).filter(d => d.kind === "request" && d.text.includes(id)).at(-1)!.wake).toBe(false);
    agrees(t);
  }, SLOW);
});

describe("미룬 일은 맡기지 못한다", () => {
  test("번호로, 인용으로, 합쳐서, 때를 정해서, 새 팀장에게, 요청을 적지 않고 맡겨도 409 다", async () => {
    const { t, id, color, mail } = await three();
    await hold(t, id, [mail]);
    const count = () => t.store.listDeliveries(t.project.id).filter(d => d.kind === "instruction").length, before = count(), team = t.store.listMembers(t.project.id).length;
    noteOffered(t.store, t.worker.id, Date.now());
    for (const args of [
      { request_id: id, items: [{ item: mail }] },
      { request_id: id, items: [{ quote: MAIL.quote, text: "메일" }] },
      { request_id: id, items: [{ item: color }, { item: mail }] },
      { request_id: id, items: [{ item: mail }], when: { until: later(1) } },
      { items: [{ item: mail }] },
    ]) expect(await refused(give(t, args))).toContain(`대표가 나중에 하기로 한 일입니다: ${MAIL.text}`);
    expect(await refused(t.call(t.pm, "team_add", { name: "메일 담당", role: "메일", first_instruction: "메일 보내기", request_id: id, items: [{ item: mail }] }))).toContain("대표가 나중에 하기로 한 일입니다");
    expect([count(), t.store.listMembers(t.project.id).length]).toEqual([before, team]);
    // 일을 고르지 않고 맡기면 하지 않을 일을 지시 끝에 적는다.
    await assigned(t, { text: "나머지 하기", request_id: id });
    expect(t.runner.textsTo(t.worker.id).at(-1)).toContain(`하지 않는 일(대표가 나중으로 미룸): ${MAIL.text}`);
  }, SLOW);

  test("요청째 미뤘으면 PM 이 그 요청을 처리하던 턴에서 요청을 적지 않고 맡겨도 409 다", async () => {
    const t = await checksOn({ items: "off" }), { id } = await asked(t, ONE);
    await hold(t, id);
    for (const args of [{ request_id: id }, {}]) expect(await refused(give(t, args))).toContain("대표가 나중에 하기로 한 일입니다");
    // PM 이 직접 다른 까닭으로 도는 턴이면 막지 않는다.
    await rest(t, t.pm);
    await ok(give(t, { text: "의존성 살피기" }));
  }, SLOW);

  test("'정리:'는 되고 단계도 항목도 그대로다. 정리 지시와 한 봉투로 들어온 다른 일의 막힘은 그 일에 적힌다", async () => {
    const { t, id, color, pay, row } = await three();
    noteOffered(t.store, t.worker.id, Date.now());
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await hold(t, id, [color]);
    expect(row(color)).toMatchObject({ hold: { by: "owner" }, doing: [{ name: t.worker.name }] });
    const items = t.book.items(id).map(i => [i.id, i.state]), stage = current(t, id).stage, links = current(t, id).links.length;
    await ok(give(t, { text: "정리: 색은 깨지지 않는 데까지만 하고 멈춘다", request_id: id }));
    expect([t.book.items(id).map(i => [i.id, i.state]), current(t, id).stage, current(t, id).links.length]).toEqual([items, stage, links]);
    await ok(give(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }));
    // 까닭을 적고 끝낸 턴이라 보고 보완이 따라붙지 않는다.
    await ok(t.call(t.worker, "post", { kind: "진행", title: "색을 바꾸다 쉽니다", wait: { for: "빌드가 끝나기", until: later(1) } }));
    t.runner.end(t.worker.id);
    await until(() => t.runner.textsTo(t.worker.id).at(-1)!.includes("결제 고치기") && t.runner.isBusy(t.worker.id), "두 지시를 함께 받음");
    expect(t.runner.textsTo(t.worker.id).at(-1)).toContain("정리: 색은");
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "결제 열쇠가 없습니다" }));
    expect([row(pay).blocked?.why, row(color).blocked]).toEqual(["결제 열쇠가 없습니다", undefined]);
    agrees(t);
  }, SLOW);
});

describe("아직 안 나간 지시", () => {
  test("모두 미룬 일이면 거두고, 섞였으면 하지 않을 일을 적는다", async () => {
    const { t, id, color, pay, mail } = await three();
    await assigned(t, { text: "다른 일" });
    await ok(give(t, { text: "메일 보내기", request_id: id, items: [{ item: mail }] }));
    await ok(give(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] }));
    const reply = await hold(t, id, [mail, pay]);
    expect(reply).toContain("보류했습니다");
    expect(handed(t, id).at(-1)).toContain("아직 안 나간 지시 1건을 거뒀습니다");
    const waiting = t.store.listPending(t.worker.id).filter(d => d.kind === "instruction").map(d => d.text);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toContain(`하지 않는 일(대표가 나중으로 미룸): ${PAY.text}`);
    expect(waiting[0]).toContain(`- ${color} `);
    expect(waiting[0]).not.toContain(`- ${pay} `);
    agrees(t);
  }, SLOW);

  test("미뤄서 거둔 일을 다시 시작해 다른 팀장이 끝내면 끝난 일이고, PM 의 완료가 받아진다", async () => {
    const t = await checksOn({ items: "on" }), { id } = await asked(t, "로그인 단추 색을 바꿔 줘. 그리고 결제 오류를 고쳐 줘", { items: [COLOR, PAY] }), [color, pay] = rows(t, id).map(r => r.id) as [string, string];
    const other = (await three(t)).other;
    await assigned(t, { text: "다른 일" });
    await ok(give(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] }));
    await hold(t, id, [color]);
    expect(t.store.listPending(t.worker.id).filter(d => d.kind === "instruction")).toEqual([]);
    await resume(t, id, [color]);
    await assigned(t, { text: "색과 결제 하기", request_id: id, items: [{ item: color }, { item: pay }] }, other);
    await report(t, other, [{ item: color, state: "done", note: "바꿨습니다" }, { item: pay, state: "done", note: "고쳤습니다" }]);
    expect(where(t, id)).toEqual(["done", "done"]);
    await ok(finish(t, id));
    expect(current(t, id).stage).toBe("done");
  }, SLOW);
});

describe("거둔 지시", () => {
  test("PM 이 안 나간 지시를 거두면 그 팀장의 답을 기다리지 않는다: 다른 팀장이 끝내면 끝난 일이다", async () => {
    const { t, id, color, other } = await three();
    await assigned(t, { text: "다른 일" });
    await ok(give(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] }));
    const waiting = t.store.listPending(t.worker.id).find(d => d.kind === "instruction")!;
    await ok(t.call(t.pm, "withdraw", { deliveryId: waiting.id }));
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] }, other);
    await report(t, other, [{ item: color, state: "done", note: "바꿨습니다" }]);
    expect(where(t, id)).toEqual(["done", "open", "open"]);
  }, SLOW);
});

describe("미룬 일이 남은 완료", () => {
  const doneOne = async (t: Checks, id: string, item: string) => { await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item }] }); await report(t, t.worker, [{ item, state: "done", note: "바꿨습니다" }]); };
  const BOTH = "로그인 단추 색을 바꿔 줘. 그리고 안내 메일을 보내 줘";

  test("검사가 켜졌든 지켜보기든 옛 도구를 든 세션이든 검사가 터지든, 끝난 일이 있고 보류만 남으면 일부 끝이고 요청은 열려 있다", async () => {
    for (const how of ["on", "watch", "old", "broken"] as const) {
      const t = await checksOn({ items: how === "watch" ? "watch" : "on", shaped: how !== "old" }), { id } = await asked(t, BOTH, { items: [COLOR, MAIL] }), [color, mail] = rows(t, id).map(r => r.id) as [string, string];
      if (how === "old") { await assigned(t, { text: "색 바꾸기", request_id: id }); t.db.run("UPDATE request_items SET state = 'done' WHERE id = ?", [color]); await rest(t, t.worker); }
      else await doneOne(t, id, color);
      await hold(t, id, [mail]);
      if (how === "broken") Reflect.set(t.book, "returnedCount", () => { throw new Error("장부를 읽지 못함"); });
      const reply = await ok(finish(t, id));
      expect([how, reply.includes("남은 것은 보류뿐이라 요청은 열어 둡니다. 다시 알리지 않아도 됩니다"), current(t, id).stage === "done", where(t, id)]).toEqual([how, true, false, ["done", "held"]]);
      const line = news(t).find(x => x.includes("일부 끝"));
      expect([how, line?.includes(`나머지 1가지는 보류(${MAIL.text})`)]).toEqual([how, true]);
      agrees(t);
    }
  }, SLOW);

  test("일을 나눠 적지 않는 프로젝트: 답한 일이 없는 요청째 보류의 완료는 돌려보내고, 모두 끝났다는 보고가 있으면 받는다", async () => {
    const t = await checksOn({ items: "off" }), { id } = await asked(t, ONE);
    await assigned(t, { text: "버튼 넣기", request_id: id });
    await hold(t, id);
    expect(await refused(finish(t, id))).toContain("대표가 나중에 하기로 한 일입니다");
    expect([current(t, id).stage === "done", !!seen(t, id).hold]).toEqual([false, true]);
    // 정리하기 전에 끝나 버렸으면 그 완료를 받는다.
    await report(t, t.worker, []);
    await ok(finish(t, id));
    expect([current(t, id).stage, liveHolds(t.store, id)]).toEqual(["done", []]);
  }, SLOW);

  test("보류한 일을 '못 함'으로 적으면 받지 않고, '하지 않는 일'은 받는다", async () => {
    const { t, id, color, pay, mail } = await three();
    await hold(t, id, [mail]);
    expect(await refused(finish(t, id, { results: [{ item: color, state: "done", note: "바꿨습니다", ref: "8f3a2c1" }, { item: pay, state: "done", note: "고쳤습니다", ref: "8f3a2c1" }, { item: mail, state: "not_done", note: "나중에" }] }))).toContain(MAIL.text);
    expect(where(t, id)).toEqual(["open", "open", "held"]);
    await ok(t.call(t.pm, "request_items", { request_id: id, not_ask: [{ quote: MAIL.quote, note: "대표가 빼라고 함" }] }));
    // 뺀 일은 막힘에도 보류에도 남지 않는다.
    expect(rows(t, id).map(r => r.id)).toEqual([color, pay]);
    expect(where(t, id)).toEqual(["open", "open"]);
    agrees(t);
  }, SLOW);

  test("보류 중에 끝나면 끝난 일이고, 보류한 뒤 새로 막히면 막힘이다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await hold(t, id, [color, pay]);
    expect(where(t, id)).toEqual(["held", "held", "open"]);
    skip(1);
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "결제 열쇠가 없습니다", blocked_items: [pay], results: [{ item: color, state: "done", note: "바꿨습니다", ref: "8f3a2c1" }] }));
    expect(where(t, id)).toEqual(["done", "blocked", "open"]);
    expect(row(color).hold).toBeUndefined();
    expect(liveHolds(t.store, id).some(h => h.itemId === color)).toBe(false);
    agrees(t);
  }, SLOW);
});

describe("서버가 스스로 시작시키지 않는다", () => {
  /** 색 일을 맡은 팀장이 한 시간 뒤까지 기다린다고 적고 쉰다. */
  async function waiting() {
    const s = await three(), own = waits(s.t.store);
    own.zone = () => "UTC";
    for (const m of [s.t.worker, s.other]) noteOffered(s.t.store, m.id, Date.now());
    await assigned(s.t, { text: "색 바꾸기", request_id: s.id, items: [{ item: s.color }] });
    const pass = async (minutes: number) => { for (let left = minutes; left > 0; left -= 4) { skip(Math.min(4, left)); await own.tick(); await Bun.sleep(3); } };
    return { ...s, own, pass };
  }

  test("팀장이 적은 기다림의 때가 돼도 깨우지 않고, 다시 시작하면 한 번 깨운다", async () => {
    const { t, id, color, pass } = await waiting();
    await ok(t.call(t.worker, "post", { kind: "진행", title: "잠시 쉽니다", wait: { for: "빌드가 끝나기", until: later(1) } }));
    await rest(t, t.worker);
    await hold(t, id, [color]);
    await rest(t, t.pm);
    await pass(90);
    expect(texts(t, t.worker, "기다리던 때가 됐습니다")).toBe(0);
    await resume(t, id, [color]);
    expect(handed(t, id).at(-1)).toContain("깨워 이어서 하게 합니다");
    await pass(8);
    expect(texts(t, t.worker, "기다리던 때가 됐습니다")).toBe(1);
  }, SLOW);

  test("적어 둔 지시는 미룬 동안 들어가지 않고, 다시 시작하면 다음 틱에 한 번만 들어간다. PM 이 아무것도 하지 않아도 다시 묻지 않는다", async () => {
    const { t, id, pay, other, pass } = await waiting();
    await ok(give(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }], when: { until: later(1) } }, other));
    await hold(t, id, [pay]);
    await rest(t, t.pm);
    const asks = texts(t, t.pm, "보고 보완");
    await pass(90);
    expect(texts(t, other, "결제 고치기")).toBe(0);
    expect(where(t, id)).toEqual(["open", "held", "open"]);
    await resume(t, id, [pay]);
    expect(handed(t, id).at(-1)).toContain("적어 둔 지시를 넣습니다");
    await until(() => texts(t, t.pm, "다시 시작]") === 1, "PM 이 받음");
    await rest(t, t.pm);
    await pass(8);
    await until(() => texts(t, other, "결제 고치기") === 1, "지시가 들어감");
    await pass(20);
    expect([texts(t, other, "결제 고치기"), texts(t, t.pm, "보고 보완")]).toEqual([1, asks]);
    expect(where(t, id)).toEqual(["open", "open", "open"]);
  }, SLOW);

  test("미루지 않은 일과 섞인 적어 둔 지시는 PM 에게 돌아간다", async () => {
    const { t, id, pay, mail, other, pass } = await waiting();
    await ok(give(t, { text: "결제와 메일", request_id: id, items: [{ item: pay }, { item: mail }], when: { until: later(1) } }, other));
    await hold(t, id, [pay]);
    await rest(t, t.pm);
    await pass(70);
    expect(texts(t, other, "결제와 메일")).toBe(0);
    await until(() => texts(t, t.pm, "적어 둔 지시를 넣지 못했습니다") === 1, "PM 이 앎");
    expect(t.runner.textsTo(t.pm.id).find(x => x.includes("적어 둔 지시를 넣지 못했습니다"))).toContain(`대표가 나중으로 미룬 일이 섞여 있습니다: ${PAY.text}`);
  }, SLOW);

  test("결재의 답과 맡긴 일의 끝으로 깨우는 글에는 이어서 하지 말라는 줄이 붙는다. 미룬 것이 없으면 글이 그대로다", async () => {
    for (const held of [true, false]) {
      const { t, id, color } = await waiting();
      await ok(t.call(t.worker, "ask", { title: "어느 색으로 할까요?", options: [{ k: "a", label: "파랑" }, { k: "b", label: "초록" }], rec: "a", detail: "둘 다 준비돼 있습니다" }));
      await rest(t, t.worker);
      const card = t.store.listOpenDecisions(t.project.id)[0]!;
      if (held) await hold(t, id, [color]);
      const delivery = current(t, id).links.at(-1)!.deliveryId, line = `\n이 일은 대표가 나중으로 미뤘습니다: ${COLOR.text}. 이어서 하지 말고 결과만 적으세요`;
      expect(heldLine(t.store, t.worker.id, [delivery])).toBe(held ? line : "");
      await t.orch.answerDecision(card.id, { choice: "a" });
      await until(() => t.store.listDeliveries(t.project.id).some(d => d.kind === "answer" && d.memberId === t.worker.id), "답이 감");
      expect(t.store.listDeliveries(t.project.id).find(d => d.kind === "answer" && d.memberId === t.worker.id)!.text.includes(line)).toBe(held);
    }
  }, SLOW);

  test("잊힌 일과 [빈 항목] 과 먼저 말 걸기에 미룬 일이 없고, 다시 시작한 직후에도 잊힌 일로 뜨지 않는다", async () => {
    const { t, id, color, pay, mail, pass } = await waiting();
    // 까닭을 적지 않고 쉰다.
    await ok(t.call(t.worker, "post", { kind: "진행", title: "잠시 쉽니다" }));
    await rest(t, t.worker);
    await hold(t, id);
    await rest(t, t.pm);
    await pass(170);
    expect(texts(t, t.pm, "멈춘 일 ")).toBe(0);
    const port = { store: t.store, busy: (m: Member) => t.runner.isBusy(m.id) };
    skip(4 * 60);
    expect([quietFor(port, current(t, id), 0, Date.now()), unmerged(port, current(t, id), Date.now())]).toEqual([null, false]);
    expect(texts(t, t.pm, "[빈 항목]")).toBe(0);
    await resume(t, id);
    await rest(t, t.pm);
    await pass(60);
    expect(texts(t, t.pm, "멈춘 일 ")).toBe(0);
    await pass(80);
    await until(() => texts(t, t.pm, "멈춘 일 ") === 1, "두 시간 뒤에는 안다");
    expect([color, pay, mail].every(x => rows(t, id).some(r => r.id === x && !r.hold))).toBe(true);
  }, SLOW);

  test("미루라는 글에 PM 이 아무것도 하지 않아도 보고를 다시 묻지 않는다", async () => {
    const t = await checksOn({ items: "off" }), { id } = await asked(t, ONE);
    await assigned(t, { text: "버튼 넣기", request_id: id });
    await rest(t, t.pm);
    const asks = texts(t, t.pm, "보고 보완");
    await hold(t, id);
    await until(() => texts(t, t.pm, "보류]") === 1, "PM 이 받음");
    await rest(t, t.pm); await Bun.sleep(30);
    expect([texts(t, t.pm, "보고 보완"), t.store.listPending(t.pm.id).some(d => d.text.includes("보고 보완"))]).toEqual([asks, false]);
  }, SLOW);
});

describe("다시 시작", () => {
  test("못 한 일은 다시 열리고, 막힌 채 미룬 일은 진행 중이 되며 요청의 단계도 막힘이 아니다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await report(t, t.worker, [{ item: color, state: "not_done", note: "색 이름표가 없습니다" }, { item: pay, state: "done", note: "고쳤습니다" }]);
    expect(where(t, id)[0]).toBe("blocked");
    await resume(t, id, [color]);
    expect([where(t, id)[0], row(color).state]).toEqual(["open", "open"]);
    await assigned(t, { text: "색 다시 하기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "색 이름표가 없습니다" })); await rest(t, t.worker);
    expect(current(t, id).stage).toBe("blocked");
    skip(1);
    await hold(t, id, [color]);
    expect([row(color).hold?.by, !!row(color).hold?.blocked]).toEqual(["owner", true]);
    skip(1);
    await resume(t, id, [color]);
    expect([where(t, id), current(t, id).stage]).toEqual([["open", "done", "open"], "accepted"]);
    agrees(t);
  }, SLOW);

  test("미루지 않은 막힌 일에 한 '다시 시작해'도 PM 에게 간다. 고르지 않으면 막힌 일이다", async () => {
    const { t, id, color, pay } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "색 이름표가 없습니다" })); await rest(t, t.worker);
    skip(1);
    await resume(t, id);
    const told = handed(t, id).at(-1)!;
    expect([told.includes(`- ${color} `), told.includes(`- ${pay} `), where(t, id)]).toEqual([true, false, ["open", "open", "open"]]);
    agrees(t);
  }, SLOW);

  test("지금 하는 중인 일이면 바꾸지 않고 상태를 돌려준다. 대표에게 거짓으로 답하지 않게 reply 도 남기지 않는다", async () => {
    const { t, id, color } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    const before = state(t), said = t.store.listMessages(t.project.id).filter(m => m.body.includes(SPOKE)).length, reply = await resume(t, id, [color]);
    expect(reply).toContain("지금 하고 있는 일입니다");
    expect(reply).toContain(`하는 중(${t.worker.name})`);
    expect([state(t), t.store.listMessages(t.project.id).filter(m => m.body.includes(SPOKE)).length]).toEqual([before, said]);
  }, SLOW);
});

describe("맡길 때부터 나중에 할 일", () => {
  test("하나뿐인 요청과 모두 나중인 요청은 보류로 만들어지고 PM 을 깨우지 않는다", async () => {
    for (const items of [[{ text: "환불 버튼 넣기", quote: ONE, later: true }], [COLOR, PAY, MAIL].map(x => ({ ...x, later: "true" }))]) {
      const t = await checksOn(), body = items.length === 1 ? ONE : THREE;
      const reply = await ok(ask(t, "create", null, body, { note: "나중 일", items })), id = /#(rq_\S+)/.exec(reply)![1]!.replace(/[^\w]+$/, "");
      expect(reply).toContain("보류로 적었습니다");
      const delivery = t.store.listDeliveries(t.project.id).find(d => d.kind === "request" && d.text.includes(id))!;
      expect([delivery.wake, delivery.text.includes("맡기지 말고 다시 시작하라는 글을 기다리세요"), delivery.text.includes("시킨 일:")]).toEqual([false, true, false]);
      if (items.length === 1) expect(seen(t, id).hold?.by).toBe("owner"); else expect(where(t, id)).toEqual(["held", "held", "held"]);
      agrees(t);
      await resume(t, id);
      expect(items.length === 1 ? seen(t, id).hold : where(t, id).includes("held")).toBeFalsy();
      await until(() => texts(t, t.pm, "다시 시작]") === 1, "PM 이 받음");
    }
  }, SLOW);

  test("일부만 나중이면 처음 글의 시킨 일에서 빠져 따로 적히고, 그 일만 보류다", async () => {
    const t = await checksOn(), { id } = await asked(t, THREE, { items: [COLOR, PAY, { ...MAIL, later: true }] });
    expect(where(t, id)).toEqual(["open", "open", "held"]);
    const [first, after] = handed(t, id)[0]!.split("나중에 할 일(맡기지 않는다.");
    expect([first!.includes(COLOR.text), first!.includes(PAY.text), first!.includes(`${rows(t, id)[2]!.id}`), after!.includes(MAIL.text)]).toEqual([true, true, false, true]);
    expect(first).not.toContain("목록에 없는");
    agrees(t);
    // 덧붙인 일도 같다.
    await amended(t, id, "약도도 넣어 줘. 그리고 사진도 골라 줘", { items: [{ text: "약도 넣기", quote: "약도도 넣어 줘" }, { text: "사진 고르기", quote: "사진도 골라 줘", later: true }] });
    expect(rows(t, id).filter(r => r.hold).map(r => r.text)).toEqual([MAIL.text, "사진 고르기"]);
    agrees(t);
  }, SLOW);

  test("인용이 틀린 나중 일이면 요청을 만들지 않고 대표에게 남긴 말도 없다", async () => {
    const t = await checksOn(), requests = () => (t.db.query("SELECT COUNT(*) AS n FROM owner_requests").get() as { n: number }).n;
    const reply = await refused(ask(t, "create", null, THREE, { note: "화면 손보기", items: [COLOR, PAY, { text: "약도 넣기", quote: "약도를 넣어 줘", later: true }] }));
    expect(reply).toContain("「약도 넣기」");
    expect([requests(), t.store.listMessages(t.project.id).some(m => m.body.includes(SPOKE))]).toEqual([0, false]);
  }, SLOW);

  test("일을 나눠 적지 않는 프로젝트에서 일부만 나중이면 PM 글에는 적고 보류 칸에는 없다고 알린다", async () => {
    const t = await checksOn({ items: "off" }), reply = await ok(ask(t, "create", null, THREE, { note: "화면 손보기", items: [COLOR, PAY, { ...MAIL, later: true }] }));
    expect(reply).toContain("보류 칸에는 보이지 않습니다");
    const text = t.store.listDeliveries(t.project.id).find(d => d.kind === "request")!.text;
    expect(text.split("나중에 할 일(맡기지 않는다.")[1]).toContain(MAIL.text);
  }, SLOW);

  test("느슨한 꼴을 읽는다: 글자 하나, JSON 글자, true 가 아닌 later", () => {
    const loose = (args: Record<string, unknown>) => looseRequestItems({ action: "hold", ...args });
    expect(loose({ tasks: "안내 메일" })).toEqual({ action: "hold", tasks: ["안내 메일"] });
    expect(loose({ tasks: '["안내 메일", "색"]' })).toEqual({ action: "hold", tasks: ["안내 메일", "색"] });
    // 객체와 겹친 목록은 안의 이름이나 번호를 꺼낸다. 읽지 못한 것은 버리지 않고 남겨, 요청 전체로 읽히지 않고 목록을 돌려받게 한다.
    expect(loose({ tasks: [{ text: "안내 메일" }, { id: "ri_1" }, [["ri_2"]], " "] })).toEqual({ action: "hold", tasks: ["안내 메일", "ri_1", "ri_2"] });
    expect(loose({ tasks: [3] })).toEqual({ action: "hold", tasks: ["읽지 못한 값 3"] });
    expect(loose({ items: [{ text: "안내 메일" }] })).toEqual({ action: "hold", tasks: ["안내 메일"] });
    expect(loose({ action: "resume", items: [MAIL] })).toEqual({ action: "resume", items: [MAIL], tasks: [MAIL.text] });
    expect(loose({ tasks: [], items: [] })).toEqual({ action: "hold" });
    expect(loose({ action: "create", tasks: ["색"], items: JSON.stringify([{ ...COLOR, later: "true" }, { ...PAY, later: "아니" }, { ...MAIL, later: false }]) }))
      .toEqual({ action: "create", items: [{ ...COLOR, later: true }, PAY, MAIL] });
  });
});

describe("취소", () => {
  test("끝난 일은 그대로이고, 남은 일만 취소됨이다. 보류는 끝난다", async () => {
    const { t, id, color, pay, mail, other } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await assigned(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }] }, other);
    await report(t, t.worker, [{ item: color, state: "done", note: "바꿨습니다" }]);
    await hold(t, id, [mail]);
    await ok(ask(t, "cancel", id, "그만둬"));
    expect([current(t, id).stage, where(t, id), liveHolds(t.store, id)]).toEqual(["dropped", ["done", "cancelled", "cancelled"], []]);
  }, SLOW);

  test("보류만 남아 '보고됨'인 요청은 보류한 일만 취소하고 끝난 요청이 된다", async () => {
    const { t, id, color, pay, mail } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await hold(t, id, [mail]);
    await report(t, t.worker, [{ item: color, state: "done", note: "바꿨습니다" }, { item: pay, state: "done", note: "고쳤습니다" }]);
    expect(current(t, id).stage).toBe("reported");
    const reply = await ok(ask(t, "cancel", id, "나머지는 하지 마"));
    expect(reply).toContain(`보류해 둔 일만 취소하고 요청을 끝냈습니다: 「${MAIL.text}」`);
    expect([current(t, id).stage, where(t, id), liveHolds(t.store, id)]).toEqual(["done", ["done", "done", "cancelled"], []]);
  }, SLOW);

  test("'보고됨'인 요청의 미룬 일을 다시 시작하면 요청도 다시 진행 중이다", async () => {
    const { t, id, color, pay, mail } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await hold(t, id, [mail]);
    await report(t, t.worker, [{ item: color, state: "done", note: "바꿨습니다" }, { item: pay, state: "done", note: "고쳤습니다" }]);
    await resume(t, id);
    expect([current(t, id).stage, where(t, id)]).toEqual(["accepted", ["done", "done", "open"]]);
    agrees(t);
  }, SLOW);
});

describe("비서가 아는 것", () => {
  test("판 요약에는 보류나 막힌 일이 있을 때만 줄이 붙고, requests 는 일마다의 상태를 준다", async () => {
    const { t, id, color, pay, mail } = await three(), lines = () => boardDigest(t.store, t.secretary).text;
    expect(lines()).not.toMatch(/보류: |막힌 일: /);
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "색 이름표가 없습니다" })); await rest(t, t.worker);
    await hold(t, id, [mail], { note: "명절 지나고" });
    expect(lines()).toContain(`  보류: ${MAIL.text}(대표가 나중에 · 명절 지나고)`);
    expect(lines()).toContain(`  막힌 일: ${COLOR.text}`);
    const view = JSON.parse(await ok(t.call(t.secretary, "requests", { request_id: id }))) as { tasks?: { id: string; name: string; state: string }[] } & Record<string, unknown>;
    const tasks = view.tasks ?? (Object.values(view).find(v => v && typeof v === "object" && "tasks" in v) as { tasks: { id: string; name: string; state: string }[] }).tasks;
    expect(tasks.map(x => x.id)).toEqual([color, pay, mail]);
    expect(tasks[0]!.state).toContain("막힘(색 이름표가 없습니다");
    expect(tasks[2]!.state).toContain("명절 지나고");
  }, SLOW);
});

describe("미룬 일은 말없이 풀리거나 사라지지 않는다", () => {
  const calm = (t: Checks, asks: number) => expect([texts(t, t.pm, "보고 보완"), t.store.listPending(t.pm.id).some(d => d.text.includes("보고 보완")), news(t).some(x => x.includes("보완 요청 뒤에도"))]).toEqual([asks, false, false]);

  test("보류 때문에 멈춘 팀장이 완료로 보고해도 요청을 닫지 않는다. PM 에게 완료를 재촉하지도 않고, 다시 시작할 수 있다", async () => {
    for (const items of ["on", "off"] as Mode[]) {
      const t = await checksOn({ items }), { id } = await asked(t, ONE);
      await assigned(t, { text: "버튼 넣기", request_id: id });
      await hold(t, id);
      skip(1);
      await ok(give(t, { text: "정리: 깨지지 않는 데까지만 하고 멈춘다", request_id: id }));
      t.runner.end(t.worker.id);
      await until(() => texts(t, t.worker, "정리: 깨지지") === 1 && t.runner.isBusy(t.worker.id), "정리 지시를 받음");
      skip(1);
      await report(t, t.worker, []);
      await rest(t, t.pm);
      const asks = texts(t, t.pm, "보고 보완");
      expect([items, await refused(finish(t, id))]).toEqual([items, expect.stringContaining("보류로 열어 둡니다")]);
      expect([items, current(t, id).stage === "done", seen(t, id).hold?.by]).toEqual([items, false, "owner"]);
      await rest(t, t.pm); await Bun.sleep(30);
      calm(t, asks);
      agrees(t);
      await resume(t, id);
      expect([items, seen(t, id).hold, current(t, id).stage === "done"]).toEqual([items, undefined, false]);
    }
  }, SLOW);

  test("맡기기 전에 미룬 요청은 PM 이 아무것도 하지 않아도 다시 묻지 않고, 번호 없는 막힘은 보류를 깨지 않고 알림으로 간다", async () => {
    for (const items of ["on", "off"] as Mode[]) {
      const t = await checksOn({ items }), { id } = await asked(t, ONE);
      await hold(t, id);
      await rest(t, t.pm); await Bun.sleep(30); await rest(t, t.pm);
      calm(t, 0);
      const reply = await ok(t.call(t.pm, "owner_notify", { kind: "막힘", title: "맡길 수 없습니다", request_id: id }));
      expect([items, reply.includes("보류는 그대로"), current(t, id).stage === "blocked", seen(t, id).hold?.by, news(t).some(x => x.includes("맡길 수 없습니다"))]).toEqual([items, true, false, "owner", true]);
      agrees(t);
    }
  }, SLOW);

  /** 색과 결제는 끝났고, 다른 팀장이 하던 메일은 미뤄 정리시켰다. */
  async function mostlyDone() {
    const s = await three(), { t, id, color, pay, mail, other } = s;
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await assigned(t, { text: "메일 보내기", request_id: id, items: [{ item: mail }] }, other);
    await hold(t, id, [mail]);
    await report(t, t.worker, [{ item: color, state: "done", note: "바꿨습니다" }, { item: pay, state: "done", note: "고쳤습니다" }]);
    await ok(finish(t, id));
    expect(current(t, id).stage).toBe("in_progress");
    return s;
  }
  test("끝난 일이 있고 보류만 남았으면 단계와 상관없이 보류한 일만 취소한다. 하던 팀장에게만 멈추라고 전한다", async () => {
    const { t, id, other } = await mostlyDone(), before = texts(t, t.worker, "취소했습니다");
    const reply = await ok(ask(t, "cancel", id, "미뤄 둔 메일은 하지 마"));
    expect(reply).toContain(`보류해 둔 일만 취소하고 요청을 끝냈습니다: 「${MAIL.text}」`);
    expect([current(t, id).stage, where(t, id), handed(t, id).some(x => x.includes("취소]"))]).toEqual(["done", ["done", "done", "cancelled"], false]);
    await until(() => texts(t, other, "대표가 이 일을 취소했습니다") === 1, "하던 팀장이 앎");
    expect(texts(t, t.worker, "취소했습니다")).toBe(before);
  }, SLOW);

  test("합치지 않은 작업본이 있으면 끝난 일은 그대로 반영하게 PM 에게 전하고 요청을 열어 둔다", async () => {
    const { t, id } = await mostlyDone(), real = t.store.getWorktreeForMember.bind(t.store);
    t.store.getWorktreeForMember = ((memberId: string) => memberId === t.worker.id ? { id: "wt_1", memberId, state: "active", lastAhead: 1, mergedAt: null, createdAt: 0 } : real(memberId)) as typeof t.store.getWorktreeForMember;
    await rest(t, t.pm);
    const reply = await ok(ask(t, "cancel", id, "미뤄 둔 메일은 하지 마"));
    expect(reply).not.toContain("요청을 끝냈습니다");
    expect([current(t, id).stage, where(t, id)]).toEqual(["reported", ["done", "done", "cancelled"]]);
    await until(() => texts(t, t.pm, "끝난 일은 되돌리지 말고 그대로 반영") === 1, "PM 이 앎");
    t.store.getWorktreeForMember = real;
    await ok(finish(t, id));
    expect(current(t, id).stage).toBe("done");
  }, SLOW);

  test("미룬 일에 팀장이 '못 함'이라 답해도 보류로 남는다. 앞서 적힌 것도 보류다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await hold(t, id, [color]);
    skip(1);
    const reply = await ok(t.call(t.worker, "post", { kind: "완료", title: "결제는 끝", results: [{ item: pay, state: "done", ref: "8f3a2c1" }, { item: color, state: "not_done", note: "대표가 나중으로 미뤄 멈췄습니다" }] }));
    expect(reply).toContain("대표가 나중으로 미룬 일");
    expect(where(t, id)).toEqual(["held", "done", "open"]);
    agrees(t);
    t.db.run("UPDATE request_items SET state = 'not_done', state_note = '멈췄습니다', state_at = ? WHERE id = ?", [new Date(Date.now() + 1000).toISOString(), color]);
    expect([where(t, id)[0], row(color).hold?.blocked?.why]).toEqual(["blocked", "멈췄습니다"]);
    expect(row(color).blocked).toBeUndefined();
  }, SLOW);

  test("미룬 일을 못 했다고 적은 막힘 보고는 남은 다른 일의 막힘이다. 다른 일이 없으면 그 일이 새로 막힌 것이다", async () => {
    const { t, id, color, pay, row } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await hold(t, id, [color]);
    skip(1);
    const stuck = (title: string) => ok(t.call(t.worker, "post", { kind: "막힘", title, results: [{ item: color, state: "not_done", note: "나중에 하기로 함" }] }));
    await stuck("계정이 없습니다");
    expect([where(t, id), row(pay).blocked?.why]).toEqual([["held", "blocked", "open"], "계정이 없습니다"]);
    agrees(t);
    await ok(t.call(t.worker, "post", { kind: "진행", title: "결제는 됨", results: [{ item: pay, state: "done", ref: "8f3a2c1" }] }));
    skip(1);
    await stuck("디자인 파일이 없습니다");
    expect([where(t, id), row(color).blocked?.why]).toEqual([["blocked", "done", "open"], "디자인 파일이 없습니다"]);
    agrees(t);
  }, SLOW);

  test("tasks 의 모양이 틀려도 요청 전체로 읽지 않는다. 다시 시작에 items 로 고른 일도 그 일만이다", async () => {
    const { t, id, mail } = await three(), before = state(t);
    expect(await refused(ask(t, "hold", id, LATER, { tasks: [{ name: 3 }] }))).toContain(mail);
    expect(state(t)).toBe(before);
    await ok(ask(t, "hold", id, LATER, { tasks: [{ text: MAIL.text }] }));
    expect(where(t, id)).toEqual(["open", "open", "held"]);
    await hold(t, id);
    await ok(ask(t, "resume", id, START, { items: [MAIL] }));
    expect(where(t, id)).toEqual(["held", "held", "open"]);
  }, SLOW);

  test("한 일을 나눠 맡은 팀장 가운데 기다리던 이만 서버가 깨운다: 지시를 거둔 팀장의 몫은 PM 이 다시 맡기게 적는다", async () => {
    const { t, id, color, other } = await three();
    for (const m of [t.worker, other]) noteOffered(t.store, m.id, Date.now());
    await assigned(t, { text: "다른 일" }, other);
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(give(t, { text: "색 거들기", request_id: id, items: [{ item: color }] }, other));
    await ok(t.call(t.worker, "post", { kind: "진행", title: "잠시 쉽니다", wait: { for: "빌드가 끝나기", until: later(1) } }));
    await rest(t, t.worker);
    await hold(t, id, [color]);
    await resume(t, id, [color]);
    const told = handed(t, id).at(-1)!;
    expect([told.includes("깨워 이어서 하게 합니다"), told.includes("서버가 이미 이어서 시켰습니다"), told.split("\n").some(x => x.includes(other.name) && x.includes("다시 맡기세요"))]).toEqual([true, false, true]);
  }, SLOW);

  test("나누지 않은 요청도 같다: 기다리던 팀장 하나를 깨웠다고 함께 맡은 팀장의 몫까지 시킨 것으로 치지 않는다", async () => {
    for (const items of ["on", "off"] as Mode[]) {
      const t = await checksOn({ items }), { id } = await asked(t, ONE), other = await withWorker(t, "문서 정리", "docs");
      for (const m of [t.worker, other]) { noteOffered(t.store, m.id, Date.now()); await assigned(t, { text: "버튼 넣기", request_id: id }, m); }
      await ok(t.call(t.worker, "post", { kind: "진행", title: "잠시 쉽니다", wait: { for: "빌드가 끝나기", until: later(1) } }));
      await rest(t, t.worker);
      await hold(t, id);
      await ok(give(t, { text: "정리: 깨지지 않는 데까지만 하고 멈춘다", request_id: id }, other));
      await rest(t, other);
      await resume(t, id);
      const told = handed(t, id).at(-1)!;
      expect([items, told.includes("깨워 이어서 하게 합니다"), told.includes("서버가 이미 이어서 시켰습니다"), told.includes(`${other.name}의 몫은`)]).toEqual([items, true, false, true]);
    }
  }, SLOW);

  test("고르지 않은 다시 시작은 막힌 일이 먼저다: PM 이 순서를 정해 둔 뒷일을 당기지 않는다. 미룬 일과 막힌 일이 함께 있으면 묻는다", async () => {
    const { t, id, color, pay, mail, other, row } = await three();
    await assigned(t, { text: "색 바꾸기", request_id: id, items: [{ item: color }] });
    await ok(give(t, { text: "결제 고치기", request_id: id, items: [{ item: pay }], when: { after: t.worker.name } }, other));
    await ok(t.call(t.worker, "post", { kind: "막힘", title: "계정이 없습니다" })); await rest(t, t.worker);
    skip(1);
    await hold(t, id, [mail]);
    const before = state(t), reply = await refused(ask(t, "resume", id, START));
    for (const one of [color, mail]) expect(reply).toContain(one);
    expect(state(t)).toBe(before);
    await resume(t, id, [mail]);
    skip(1);
    await resume(t, id);
    const told = handed(t, id).at(-1)!;
    expect([told.includes(`- ${color} `), told.includes(`- ${pay} `), told.includes("서버가 지금"), row(color).blocked, row(pay).hold?.by]).toEqual([true, false, false, undefined, "after"]);
    agrees(t);
  }, SLOW);

  test("시키는 말투가 없는 글도 통째로 미룬 뒤 PM 이 나누면 조각마다 보류를 잇는다", async () => {
    const t = await checksOn(), { id } = await asked(t, "로고는 파란색이 좋겠어. 그리고 글씨는 큰 편이 좋겠어");
    await hold(t, id, [], { note: "명절 지나고" });
    expect(seen(t, id).hold?.text).toBe("명절 지나고");
    await split(t, id, { text: "로고 파란색으로", quote: "로고는 파란색이 좋겠어" }, { text: "글씨 키우기", quote: "글씨는 큰 편이 좋겠어" });
    expect(where(t, id)).toEqual(["held", "held"]);
    expect(await refused(give(t, { request_id: id, items: [{ item: rows(t, id)[0]!.id }] }))).toContain("대표가 나중에 하기로 한 일입니다");
    agrees(t);
    await resume(t, id);
    expect([where(t, id), liveHolds(t.store, id)]).toEqual([["open", "open"], []]);
  }, SLOW);

  test("보류를 잇는 사정을 덧붙인 뒤에도 취소는 보류한 일의 취소다", async () => {
    const { t, id, color, pay, mail } = await three();
    await assigned(t, { text: "색과 결제", request_id: id, items: [{ item: color }, { item: pay }] });
    await hold(t, id, [mail]);
    await report(t, t.worker, [{ item: color, state: "done", note: "바꿨습니다" }, { item: pay, state: "done", note: "고쳤습니다" }]);
    expect(current(t, id).stage).toBe("reported");
    expect(await ok(ask(t, "amend", id, "참고로 이번 명절은 사흘이야"))).toContain("덧붙인 말을 보류로 적었습니다");
    await ok(ask(t, "cancel", id, "미뤄 둔 메일은 하지 마"));
    expect([current(t, id).stage, where(t, id)]).toEqual(["done", ["done", "done", "cancelled"]]);
  }, SLOW);
});
