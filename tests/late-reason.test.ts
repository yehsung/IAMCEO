// 0.4.0(S12, A-7): 30분 넘게 못 들어간 전달의 알림에 까닭과 할 일을 싣는다(server/late-reason.ts). 비서 모드를 켠 프로젝트만이다.
import { describe, expect, test } from "bun:test";
import { mustRender, SERVER_TEXTS, textRef } from "../shared/server-text.ts";
import { lateReason } from "../server/late-reason.ts";
import { PUMP_VERDICTS, type PumpVerdictCode } from "../server/pump-verdict.ts";
import { secretaryOn, started } from "./secretary-fixture.ts";

const at = new Date().toISOString();
const why = (code: string, overdue = false, silent = false) => lateReason({ code, overdueAt: overdue ? at : null }, silent)?.why ?? null;

describe("판정에서 까닭 고르기", () => {
  test("모든 판정의 표", () => {
    const expected: Partial<Record<PumpVerdictCode, string>> = {
      input_hold: "late.input_hold", receipt_check: "late.receipt", sending: "late.receipt", reopen_failed: "late.session", session_gone: "late.session",
      runner_off: "late.runner_off", manual_control: "late.manual", config_failed: "late.config", parallel_failed: "late.config",
    };
    for (const code of Object.keys(PUMP_VERDICTS) as PumpVerdictCode[]) expect([code, why(code)]).toEqual([code, (expected[code] ?? null) as ReturnType<typeof why>]);
  });
  test("잠깐이면 정상인 판정은 기한을 넘겼을 때만 까닭이다", () => {
    expect([why("compacting", true), why("waking", true), why("session_busy", true)]).toEqual(["late.compacting", "late.session", "late.session"]);
  });
  test("진전 없는 실행이 먼저이고, 판정이 없거나 모르는 값이면 null", () => {
    expect(why("busy", false, true)).toBe("late.silent");
    expect(lateReason(null, true)?.todo).toBe("late.silent_do");
    expect(lateReason(null, false)).toBeNull();
    expect(why("앞으로 생길 판정")).toBeNull();
    expect(why("toString")).toBeNull();
  });
  test("모든 까닭의 글이 두 언어에서 한 문장씩 이어진다", () => {
    const codes = Object.keys(SERVER_TEXTS).filter(code => code.startsWith("late.") && !code.endsWith("_do")) as (keyof typeof SERVER_TEXTS)[];
    expect(codes).toHaveLength(8);
    for (const code of codes) for (const lang of ["ko", "en"] as const) {
      const text = mustRender(textRef("chat.owner_late_why", { name: "디자인", what: textRef("word.owner_message"), why: textRef(code), todo: textRef(`${code}_do` as keyof typeof SERVER_TEXTS) }), lang);
      expect(text).not.toMatch(/[{}]|\.\.|undefined/);
      if (lang === "en") expect(text.replace("디자인", "")).not.toMatch(/[가-힣]/);
    }
    expect(mustRender(textRef("chat.owner_late_why", { name: "디자인", what: textRef("word.owner_message"), why: textRef("late.input_hold"), todo: textRef("late.input_hold_do") }), "ko"))
      .toBe("대표 메시지가 30분 넘게 디자인에게 전달되지 않았어요. 터미널 입력창에 쓰던 글이 남아 있어요. 터미널에서 그 글을 보내거나 지우면 이어서 전달돼요.");
  });
});

describe("지연 알림", () => {
  /** 일하는 중인 팀장에게 대표가 쓴 글이 40분째 줄에 있고, 판정은 code 로 10분째다. */
  async function late(t: Awaited<ReturnType<typeof started>>, code: PumpVerdictCode) {
    const w = (await t.orch.addMember(t.project.id, { name: "디자인", handle: "design" })).member;
    await t.orch.assign(t.project.id, "design", { text: "긴 일" });
    const sent = await t.orch.sendUserMessage(t.project.id, { text: "색을 바꿔 주세요", targetMemberId: w.id });
    const d = t.store.listPending(w.id).find(x => x.refId === sent.id)!, now = Date.now();
    t.store.db.query("UPDATE deliveries SET created_at = ? WHERE id = ?").run(new Date(now - 40 * 60_000).toISOString(), d.id);
    t.store.recordPumpVerdict(w.id, { code });
    t.store.db.query("UPDATE member_delivery_verdicts SET since = ? WHERE member_id = ?").run(new Date(now - 10 * 60_000).toISOString(), w.id);
    t.orch.notifyDelayedDeliveries(now); t.orch.notifyDelayedDeliveries(now + 60_000);
    return t.store.listMessages(t.project.id, { limit: 500 }).filter(m => m.who === "시스템" && m.kind === "막힘");
  }
  test("비서 모드: 까닭과 할 일을 말하고 알림은 한 번이다", async () => {
    const texts = await late(await secretaryOn(), "input_hold");
    expect(texts.map(m => m.textCode)).toEqual(["chat.owner_late_why"]);
    expect(texts[0]!.body).toBe("대표 메시지가 30분 넘게 디자인에게 전달되지 않았어요. 터미널 입력창에 쓰던 글이 남아 있어요. 터미널에서 그 글을 보내거나 지우면 이어서 전달돼요.");
    expect(texts[0]!.title).toBe("대표님 메시지 전달 지연");
  });
  test("비서 모드여도 까닭을 모르면 예전 문장이다", async () => {
    const texts = await late(await secretaryOn(), "pump_error");
    expect(texts.map(m => m.body)).toEqual(["디자인에게 보낸 대표님 메시지가 30분 넘게 전달되지 않았습니다. 팀 화면에서 디자인의 상태를 확인해 주세요."]);
  });
  test("비서 모드를 켜지 않은 프로젝트는 글자까지 예전과 같다", async () => {
    const texts = await late(await started(), "input_hold");
    expect(texts.map(m => m.textCode)).toEqual(["chat.owner_message_late"]);
    expect(texts[0]!.body).toMatch(/^디자인에게 보낸 대표님 메시지가 30분 넘게 전달되지 않았습니다\. 전달 #\S+를 확인해 주세요\.$/);
  });
});
