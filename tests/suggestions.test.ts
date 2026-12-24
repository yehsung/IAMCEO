// 0.4.0 먼저 제안하기(server/suggestions.ts, 신호는 server/opener-signals.ts): 언제 무엇을 묻고, 답하면 무엇이 일어나는지. 답의 허락 범위는 tests/suggestion-consent.test.ts 가 본다. 시험 글은 지어낸 것이다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { shapeOf } from "../server/opener-signals.ts";
import { projectFlows } from "../server/project-flow.ts";
import { schedules } from "../server/schedules.ts";
import type { SuggestionFacts } from "../server/suggestions.ts";
import type { Member } from "../shared/types.ts";
import { CHOICES, DAY, HOUR, helpers, iso, MIN, offer } from "./fixtures/openers.ts";
import { reserve, textsOf } from "./fixtures/schedule-rows.ts";
import { httpApi, secretaryOn, until, withWorker } from "./secretary-fixture.ts";

setDefaultTimeout(30_000);

/** 대표가 5분 전에 말했고 비서가 4분 전에 답한 프로젝트. */
async function talked(reply = "네, 확인했어요") {
  const t = helpers(await secretaryOn()), zone = "UTC";
  schedules(t.store); // 표를 연다
  t.flow(t.project.id, { briefing: false }); // 같은 틱이면 브리핑이 먼저다. 여기서는 제안만 본다.
  t.own.tick(); t.own.awakeSince = Date.now() - 10 * MIN; // 이야기를 나누기 전부터 떠 있던 서버다.
  t.own.zone = () => zone;
  const now = Date.now();
  t.ownerWrote("오늘 어디까지 됐어?", now - 5 * MIN);
  const said = (body: string, at = Date.now(), extra: Record<string, unknown> = {}) => t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "답변", body, at: iso(at), ...extra });
  said(reply, now - 4 * MIN);
  /** 틱 여러 번 뒤 남은 제안들. */
  const asked = () => { t.own.tick(); return offers(); };
  const offers = () => t.store.db.query<{ key: string; facts_json: string; message_id: string; answer: string | null }, []>("SELECT key, facts_json, message_id, answer FROM secretary_openers WHERE kind = 'suggestion' ORDER BY created_at, rowid").all().map(r => ({ ...r, facts: JSON.parse(r.facts_json) as SuggestionFacts }));
  /** 팀이 하루 전부터 깨어 있던 것으로 친다. */
  const awake = () => { t.own.tick(); t.own.awakeSince = 1; };
  const quiet = (summary = "결제 붙이기", hours = 4) => t.request(summary, "accepted", now - hours * HOUR);
  const line = (messageId: string) => t.store.listDeliveriesByRef("message", messageId).find(d => d.kind === "user_message")!.text.split("\n[서버가 붙임, 대표 말 아님] ")[1] ?? null;
  const say = async (text: string, extra: Record<string, unknown> = {}) => { const m = await t.orch.sendUserMessage(t.project.id, { text, ...extra }); await Bun.sleep(3); return { m, line: line(m.id) }; };
  return { ...t, now0: now, zone, said, asked, offers, awake, quiet, line, say };
}
type World = Awaited<ReturnType<typeof talked>>;

describe("신호", () => {
  test("① 사이에 새 지시가 있던 막힘 셋이면 묻는다. 까닭만 고친 막힘은 한 번으로 센다", async () => {
    for (const links of [2, 1]) {
      const t = await talked(), pay = await withWorker(t), now = Date.now(), id = t.request("결제 붙이기", "received", now - 9 * HOUR), times = [6, 5, 4].map(h => now - h * HOUR);
      const digest = t.book.ensureWindow(t.project.id, t.secretary.id, iso(times[0]!));
      times.forEach((at, i) => {
        if (i && i <= links) t.book.addLink(id, t.deliver(pay.id, "instruction", "다시", at - MIN), pay.id, iso(at - MIN));
        t.book.setStage(id, "blocked", "까닭", iso(at));
        t.book.addItem(digest.id, { kind: "request_blocked", wake: true, text: "막힘", requestId: id }, iso(at));
      });
      t.store.db.query("UPDATE owner_digests SET state = 'sent', sent_at = ?, delivery_id = 'dl_none' WHERE id = ?").run(iso(now), digest.id);
      t.store.db.query("UPDATE owner_requests SET updated_at = ? WHERE id = ?").run(iso(times[2]!), id);
      t.told([id], times[2]! + MIN);
      const [first] = t.asked();
      if (links === 1) { expect(first).toBeUndefined(); continue; }
      expect(first!.facts).toMatchObject({ signal: "stuck", requestId: id, question: "'결제 붙이기' 일이 3번 막혔어요. 다른 방법을 찾아보라고 할까요?", choices: CHOICES });
      expect((await t.say(CHOICES[0]!)).line).toContain(`요청 #${id}에 지금 방법을 멈추고 다른 방법을 먼저 정해 알리라고 덧붙인다`);
    }
  });

  test("② 세 시간 조용하면 묻는다. 두 시간 59분, 밤새 잔 뒤, 다시 시작한 직후, 팀장이 올린 열린 결재, 이미 나간 멈춤 알림이면 묻지 않는다", async () => {
    const run = async (hours: number, change: (t: World, id: string) => void = () => {}) => {
      const t = await talked();
      t.awake();
      change(t, t.quiet("결제 붙이기", hours));
      return t.asked()[0]?.facts.question ?? null;
    };
    expect(await run(4.5)).toBe("'결제 붙이기' 일이 4시간째 소식이 없어요. 어디까지 됐는지 PM에게 물어볼까요?");
    expect(await run(2.98)).toBeNull();
    expect(await run(13, t => { t.own.awakeSince = Date.now() - 40 * MIN; })).toBeNull();
    expect(await run(13, t => { t.own.awakeSince = 0; })).toBeNull();
    expect(await run(13, t => { t.decision("고를 것"); t.store.db.query("DELETE FROM owner_digests").run(); })).toBeNull();
    expect(await run(13, (t, id) => {
      const w = t.book.ensureWindow(t.project.id, t.secretary.id);
      t.book.addItem(w.id, { kind: "member_alert", wake: false, text: "멈췄다", requestId: id });
    })).toBeNull();
  });

  test("Mac 이 자다 깨면 틱이 깨어 있던 때를 다시 센다", async () => {
    const t = await talked();
    t.awake();
    t.quiet("결제 붙이기", 13);
    const real = t.own.now;
    t.own.now = () => real() + 6 * MIN;
    expect(t.asked()).toEqual([]);
  });

  test("③ 다 만들고 두 시간 반영하지 않았으면 묻는다. 작업본에 요청이 둘이거나 반영 카드가 떠 있으면 묻지 않는다", async () => {
    const run = async (more: "none" | "two" | "card" | "early") => {
      const t = await talked(), pay = await withWorker(t);
      await until(() => t.store.requireMember(pay.id).status === "idle" && !t.runner.isBusy(pay.id) && !t.store.listPending(pay.id).some(d => d.wake), "팀장이 쉼");
      t.built("메뉴 만들기", pay, Date.now() - (more === "early" ? 1.9 : 3) * HOUR);
      if (more === "two") t.built("배너 만들기", pay, Date.now() - 3 * HOUR);
      if (more === "card") {
        const card = t.decision("반영할까요?", { memberId: null, who: "시스템" });
        t.store.db.query("INSERT INTO server_cards (decision_id, project_id, kind, target_json, state, created_at, updated_at) VALUES (?, ?, 'merge', ?, 'asked', 1, 1)").run(card.id, t.project.id, JSON.stringify({ worktreeId: `wt_${pay.handle}` }));
        // 결재가 올라왔다는 소식 때문에 미루는 것이 아닌지 본다.
        t.store.db.query("DELETE FROM owner_digests").run();
      }
      return t.asked()[0]?.facts.question ?? null;
    };
    expect(await run("none")).toBe("'메뉴 만들기' 일은 다 만들었는데 아직 프로젝트에 합치지 않았어요. 지금 합칠까요?");
    for (const more of ["two", "card", "early"] as const) expect(await run(more)).toBeNull();
  });
});

describe("④ 되풀이된 부탁", () => {
  const ASK = "어제 매출 정리해 줘";
  /** 오늘 정오를 지금으로 두고 며칠 전들에 같은 부탁을 했다. */
  async function repeated(daysAgo: readonly number[], text = ASK) {
    const t = helpers(await secretaryOn()), today = new Date().toISOString().slice(0, 10), noon = Date.parse(`${today}T12:00:00Z`);
    t.flow(t.project.id, { briefing: false });
    t.own.zone = () => "UTC"; t.own.now = () => noon;
    schedules(t.store).now = () => noon;
    t.own.tick(); t.own.awakeSince = noon - 10 * MIN;
    const ids = daysAgo.map((day, i) => t.ownerWrote(i % 2 ? `${text}!` : text, noon - day * DAY - (day ? 170 + i : 5) * MIN).id);
    t.store.createMessage({ projectId: t.project.id, memberId: t.secretary.id, who: t.secretary.name, kind: "답변", body: "정리했어요", at: iso(noon - 3 * MIN) });
    const facts = () => { t.own.tick(); const row = t.store.db.query<{ facts_json: string }, []>("SELECT facts_json FROM secretary_openers WHERE kind = 'suggestion'").get(); return row ? JSON.parse(row.facts_json) as SuggestionFacts : null; };
    return { ...t, noon, ids, facts };
  }

  test("서로 다른 날 셋이면 묻는다. 같은 날 셋, 두 날, 오늘 말하지 않음은 아니다", async () => {
    const t = await repeated([2, 1, 0]), facts = t.facts()!;
    expect(facts).toMatchObject({ signal: "repeat", base: t.ids[1], question: expect.stringMatching(/^'어제 매출 정리해 줘!' 부탁을 요즘 3번 하셨어요\. (매일|평일마다) 오전 9시에 제가 알아서 하도록 예약해 둘까요\?$/) });
    for (const days of [[0, 0, 0], [1, 0], [3, 2, 1]]) expect((await repeated(days)).facts()).toBeNull();
    // 이레 간격이면 그 요일이다.
    expect((await repeated([14, 7, 0])).facts()!.when).toMatchObject({ repeat: "weekly", weekdays: [new Date().getUTCDay() || 7] });
  });

  test("이미 예약했거나, 배포가 들었거나, 앞 부탁의 요청이 안 끝났거나, 예약으로 들어온 글이면 묻지 않는다", async () => {
    expect((await repeated([2, 1, 0], "운영 서버에 배포해 줘")).facts()).toBeNull();
    const kept = await repeated([2, 1, 0]);
    reserve(kept, [kept.store.requireMessage(kept.ids[0]!)], ASK, { when: { repeat: "daily", time: "09:00" } });
    expect(kept.facts()).toBeNull();
    const open = await repeated([2, 1, 0]);
    open.book.insertRequest({ projectId: open.project.id, sourceMessageIds: [open.ids[1]!], secretaryId: null, pmId: null, summary: "매출", quote: "", note: null, recordMessageId: null, deliveryId: null });
    expect(open.facts()).toBeNull();
    const ran = await repeated([2, 1, 0]), schedule = reserve(ran, [ran.store.requireMessage(ran.ids[0]!)], ASK);
    ran.store.db.query("INSERT INTO schedule_runs (id, schedule_id, project_id, due_at, repeat, outcome, message_id, created_at) VALUES ('sr_1', ?, ?, 1, 'once', 'sent', ?, 1)").run(schedule.id, ran.project.id, ran.ids[1]!);
    schedules(ran.store).remove(schedule.id);
    expect(ran.facts()).toBeNull();
  });

  test("견주는 꼴은 앞의 오늘·어제와 부호만 뺀다", () => {
    expect(shapeOf("오늘 매출 정리해 줘!")).toBe(shapeOf("매출  정리해줘"));
    expect(shapeOf("이번 주 매출 정리해 줘")).toBe("매출정리해줘");
    expect(shapeOf("오늘의 매출 정리")).toBe("오늘의매출정리");
    expect(shapeOf("응 해 줘")).toBeNull();
  });

  test("좋다고 하면 서버가 물음 그대로 예약하고 첫 실행은 내일이다. 오늘 시킨 일은 그대로 간다", async () => {
    const t = await repeated([2, 1, 0]), { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [t.ids[2]!] }), facts = t.facts()!;
    // 물음은 정오에 남았다. 답도 그때 온다.
    t.store.db.query("UPDATE messages SET at = ? WHERE id = (SELECT message_id FROM secretary_openers WHERE kind = 'suggestion')").run(iso(Date.now() - MIN));
    t.store.db.query("UPDATE messages SET at = ? WHERE id = ?").run(iso(Date.now() - 2 * MIN), t.ids[2]!);
    const told = textsOf(t, t.pm.id).length, m = await t.orch.sendUserMessage(t.project.id, { text: "응" }), [made] = schedules(t.store).list(t.project.id);
    expect(made).toMatchObject({ repeat: facts.when!.repeat, time: facts.when!.time, sourceMessageId: t.ids[1], state: "active", quote: "어제 매출 정리해 줘!" });
    expect(Date.parse(made!.nextAt!)).toBeGreaterThan(Date.parse(`${iso(t.noon).slice(0, 10)}T23:59:59Z`));
    const text = t.store.listDeliveriesByRef("message", m.id).find(d => d.kind === "user_message")!.text;
    expect(text).toContain("서버가 예약을 만들었다. 결과를 그대로 말한다: 「");
    expect(text).toContain("`schedule`을 또 부르지 않는다");
    // PM 에게 '지금 하지 않는다'가 가지 않는다.
    expect(textsOf(t, t.pm.id)).toHaveLength(told);
    expect(t.book.request(request.id)!.stage).not.toBe("dropped");
  });
});

describe("언제 묻나", () => {
  const ready = async (reply?: string) => { const t = await talked(reply); t.awake(); t.quiet(); return t; };

  test("대표와 비서가 방금 이야기를 마쳤을 때만", async () => {
    const none = async (change: (t: World) => unknown, reply?: string) => { const t = await ready(reply); await change(t); expect(t.asked()).toEqual([]); };
    expect((await ready()).asked()).toHaveLength(1);
    await none(t => t.store.db.query("UPDATE messages SET at = ? WHERE mine = 1").run(iso(Date.now() - 16 * MIN)));
    await none(t => t.ownerWrote("하나 더", Date.now() - 2 * MIN));
    await none(t => t.said("방금 답", Date.now() - 30_000));
    await none(() => {}, "오전으로 할까요?");
    await none(t => t.said("골라 주세요", Date.now() - 3 * MIN, { choices: ["가", "나"] }));
    await none(t => { const w = t.book.ensureWindow(t.project.id, t.secretary.id); t.book.addItem(w.id, { kind: "request_done", wake: true, text: "끝" }); });
    const quiet = await ready(), w = quiet.book.ensureWindow(quiet.project.id, quiet.secretary.id);
    quiet.book.addItem(w.id, { kind: "owner_quiet", wake: true, text: "모음" });
    expect(quiet.asked()).toHaveLength(1);
  });

  test("서버가 뜨기 전에 나눈 이야기에는 묻지 않는다. 판을 올린 뒤에도 대표가 다시 말을 건 다음이다", async () => {
    const t = await ready();
    t.own.awakeSince = 0;
    expect(t.asked()).toEqual([]);
    expect(t.own.awakeSince).toBeGreaterThan(t.now0);
    // 조용한 일은 뜬 뒤 세 시간을 다시 기다리므로 다 만들어 둔 일로 본다.
    const pay = await withWorker(t);
    await until(() => t.store.requireMember(pay.id).status === "idle" && !t.runner.isBusy(pay.id) && !t.store.listPending(pay.id).some(d => d.wake), "팀장이 쉼");
    t.built("메뉴 만들기", pay, Date.now() - 3 * HOUR);
    const real = t.own.now, up = Date.now();
    t.own.now = () => real() + 4 * MIN;
    expect(t.asked()).toEqual([]);
    t.ownerWrote("고마워", up + MIN); t.said("네, 언제든 말씀하세요", up + 2 * MIN);
    expect(t.asked().map(one => one.facts.signal)).toEqual(["unmerged"]);
  });

  test("하루에 하나, 같은 요청에는 한 번. 오늘 브리핑에서 말한 일은 오늘 묻지 않는다", async () => {
    const t = await ready();
    t.quiet("둘째 일", 5);
    expect(t.asked()).toHaveLength(1);
    expect(t.asked()).toHaveLength(1);
    const other = await talked();
    other.awake();
    const id = other.quiet();
    other.store.db.query("INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, created_at, updated_at) VALUES ('op_b', ?, 'briefing', '2026-01-01', '2026-01-01', 'sent', ?, 1, 1)").run(other.project.id, JSON.stringify({ at: Date.now() - MIN, done: [], blocked: [`${id}:quiet`], decide: [] }));
    expect(other.asked()).toEqual([]);
  });

  test("마다했거나 답이 없으면 이레, 두 번 잇따르면 서른 날 쉰다", async () => {
    const run = async (days: number, answers: (string | null)[]) => {
      const t = await ready();
      answers.forEach((answer, i) => {
        const { rowId } = offer(t.store, t.project.id, { question: "예전 물음?" }, Date.now() - (days + i * 10) * DAY);
        t.store.db.query("UPDATE secretary_openers SET answer = ? WHERE id = ?").run(answer, rowId);
      });
      // 예전 물음이 대화의 마지막 글이 되지 않는다(더 앞에 있다).
      return t.asked().length - answers.length;
    };
    expect(await run(6, ["no"])).toBe(0);
    expect(await run(6, [null])).toBe(0);
    expect(await run(8, ["no"])).toBe(1);
    expect(await run(6, ["yes"])).toBe(1);
    expect(await run(29, ["no", null])).toBe(0);
    expect(await run(31, ["no", "no"])).toBe(1);
    expect(await run(8, ["no", "yes"])).toBe(1);
  });

  test("AI 를 부르지 않고 물음을 남긴다. 답하기 전에는 요청도 지시도 예약도 없다. 능력·스위치가 꺼지면 묻지 않는다", async () => {
    const t = await ready(), before = [t.runner.sent.length, t.store.db.query("SELECT COUNT(*) n FROM deliveries WHERE wake = 1").get()], open = t.book.list(t.project.id, 50);
    const [one] = t.asked(), message = t.store.requireMessage(one!.message_id);
    expect(message).toMatchObject({ mine: false, memberId: t.secretary.id, kind: "알림", choices: CHOICES, body: `${one!.facts.question}\n고를 것: ${CHOICES.join(" · ")}` });
    expect([t.runner.sent.length, t.store.db.query("SELECT COUNT(*) n FROM deliveries WHERE wake = 1").get()]).toEqual(before);
    expect(t.book.list(t.project.id, 50)).toEqual(open);
    expect(textsOf(t, t.secretary.id, "system").at(-1)).toContain(`네 이름으로 대표에게 제안을 남겼다: 「${one!.facts.question}」`);
    const off = await ready();
    off.flow(off.project.id, { suggestions: false });
    expect(off.asked()).toEqual([]);
  });
});

describe("답", () => {
  async function offered(facts: Partial<SuggestionFacts> = {}, minutesAgo = 0) {
    const t = await talked();
    t.awake();
    const id = t.quiet();
    await Bun.sleep(3);
    offer(t.store, t.project.id, { question: "'결제 붙이기' 일이 4시간째 소식이 없어요. 어디까지 됐는지 PM에게 물어볼까요?", requestId: id, mark: t.book.request(id)!.updatedAt, ...facts }, Date.now() - minutesAgo * MIN);
    await Bun.sleep(3);
    return { ...t, id, answer: () => t.offers().at(-1)!.answer };
  }

  test("버튼과 맞장구를 가르고, 그 뜻을 비서의 글에 붙인다", async () => {
    for (const text of [CHOICES[0]!, "응"]) {
      const t = await offered(), { line } = await t.say(text);
      expect(line).toContain(`대표가 좋다고 답했다. 할 일: \`request\`의 amend로 요청 #${t.id}에 지금 어디까지 됐는지 확인해 알리라고 덧붙인다. 이 글이 근거다`);
      expect(t.answer()).toBe("yes");
    }
    for (const text of [CHOICES[1]!, "하지 마"]) { const t = await offered(); expect((await t.say(text)).line).toContain("하지 않는다. 알겠다고 한 문장만 답한다"); expect(t.answer()).toBe("no"); }
    const t = await offered();
    expect((await t.say("그보다 버튼 색부터 바꿔 줘")).line).toContain("이 글이 그 답인지는 글을 읽고 정한다");
    expect(t.answer()).toBe("said");
  });

  test("그 사이 사정이 바뀌었으면 시작하지 않게 한다", async () => {
    const t = await offered();
    t.book.setStage(t.id, "in_progress");
    expect((await t.say("응")).line).toContain("그 사이 사정이 바뀌었다. 시작하지 말고 지금 상태를 알려 준다");
  });

  test("31분 뒤의 '응'은 늦은 답이라 다시 묻게 한다. 늦은 '괜찮아' 버튼은 그대로 마다한 것이다", async () => {
    const t = await offered({}, 31), reach = t.store.db.query("UPDATE messages SET at = ? WHERE id = (SELECT message_id FROM secretary_openers WHERE kind = 'suggestion')");
    // 앞의 이야기보다 뒤에 남은 물음으로 둔다.
    t.store.db.query("DELETE FROM messages WHERE member_id = ? AND choices_json IS NULL").run(t.secretary.id);
    t.store.db.query("UPDATE messages SET at = ? WHERE mine = 1").run(iso(Date.now() - 3 * HOUR));
    reach.run(iso(Date.now() - 31 * MIN));
    expect((await t.say("응")).line).toContain("시작하지 말고 지금도 그렇게 할지 한 번 묻는다");
    expect(t.answer()).toBe("late");
    const old = await offered();
    old.store.db.query("DELETE FROM messages WHERE member_id = ? AND choices_json IS NULL").run(old.secretary.id);
    old.store.db.query("UPDATE messages SET at = ? WHERE mine = 1").run(iso(Date.now() - 3 * DAY));
    old.store.db.query("UPDATE messages SET at = ? WHERE choices_json IS NOT NULL").run(iso(Date.now() - 2 * DAY));
    // 이틀 뒤의 첫 말은 옛 제안과 잇지 않는다.
    expect((await old.say("배너 색을 바꿔 줘")).line).toBeNull();
    const late = await offered({}, 0);
    late.own.now = () => Date.now();
    late.store.db.query("DELETE FROM messages WHERE member_id = ? AND choices_json IS NULL").run(late.secretary.id);
    late.store.db.query("UPDATE messages SET at = ? WHERE mine = 1").run(iso(Date.now() - 3 * HOUR));
    late.store.db.query("UPDATE messages SET at = ? WHERE choices_json IS NOT NULL").run(iso(Date.now() - 2 * HOUR));
    await late.say(CHOICES[1]!);
    expect(late.answer()).toBe("no");
  });

  test("제안 뒤에 비서가 다른 것을 말했거나 대표가 이미 다른 말을 했으면 그 답이 아니다. 팀원에게 쓴 글도 아니다", async () => {
    const asked = await offered();
    asked.said("버튼은 파랑으로 할까요?");
    await Bun.sleep(3);
    expect((await asked.say(CHOICES[0]!)).line).toBeNull();
    expect(asked.answer()).toBeNull();
    const direct = await offered();
    await direct.orch.sendUserMessage(direct.project.id, { text: "응", targetMemberId: direct.pm.id });
    expect(direct.answer()).toBeNull();
  });

  test("'제안 그만 받기'는 언제든 AI 를 거치지 않고 끄고, 말로 다시 켤 수 있다", async () => {
    const t = await offered(), api = await httpApi(t);
    await t.say("그 일은 두자");
    t.said("네");
    await Bun.sleep(3);
    const { line, m } = await t.say(CHOICES[2]!);
    expect(projectFlows(t.store).get(t.project.id).suggestions).toBe(false);
    expect(line).toContain("서버가 이 프로젝트의 제안을 껐다");
    expect((await (await api("GET", `/api/projects/${t.project.id}/flow`)).json() as { flow: { suggestions: boolean } }).flow.suggestions).toBe(false);
    const again = await t.say("제안 다시 해 줘"), result = await t.call(t.secretary as Member, "first_talk", { suggestions: true, source_message_id: again.m.id });
    expect(JSON.parse(result.text)).toMatchObject({ suggestions: true, say: "필요해 보이는 일이 있으면 먼저 여쭤볼게요" });
    expect(m.id).not.toBe(again.m.id);
    expect(projectFlows(t.store).get(t.project.id).suggestions).toBe(true);
  });
});
