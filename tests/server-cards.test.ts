// 0.4.0 1-6: 대표가 누르면 서버가 실행하는 카드의 공통 규칙 1~8(server/server-cards.ts). 실행하는 쪽(handler)은 가짜이고 나머지 길은 진짜다.
import { describe, expect, spyOn, test } from "bun:test";
import { ApiError } from "../server/store.ts";
import { serverCards, ServerCards, type NewServerCard, type ServerCardKind as AnyCardKind, type ServerCardOutcome, type ServerCardTargets } from "../server/server-cards.ts";
import { textRef } from "../shared/server-text.ts";
import type { AnswerReq, Decision } from "../shared/types.ts";
import { httpApi, ownerSays, secretaryOn, started } from "./secretary-fixture.ts";

const KINDS = ["merge", "push", "pr", "run_start", "draft_clear"] as const;
/** 로그인 카드는 답 말고 다른 길로도 끝난다. 그 규칙은 tests/site-login-flow.test.ts·github-connect.test.ts 가 본다. */
type ServerCardKind = Exclude<AnyCardKind, "site_login" | "github_connect">;
const TARGETS: Omit<ServerCardTargets, "site_login" | "github_connect"> = {
  merge: { worktreeId: "wt_1", base: "main", target: "a".repeat(40), requestIds: ["r_1"] },
  push: { repo: "someone/example", branch: "main", sha: "a".repeat(40), remoteSha: null },
  pr: { repo: "someone/example", branch: "work", sha: "a".repeat(40), worktreeId: "wt_1", title: "제목", issue: null },
  run_start: { runId: "run_1", hash: "h1" },
  draft_clear: { memberId: "m_1", terminalId: "t_1", draftHash: "h1" },
};
const CHANGE = { source: "wt_1", key: "k1", files: 2, risks: [] };
const YES: Record<ServerCardKind, string> = { merge: "합치기", push: "올리기", pr: "PR로 올리기", run_start: "켜기", draft_clear: "지우고 이어서 전달" };
const NO: Record<ServerCardKind, string> = { merge: "고칠 게 있어요", push: "고칠 게 있어요", pr: "고칠 게 있어요", run_start: "켜지 않기", draft_clear: "그대로 두기" };

type Base = Awaited<ReturnType<typeof started>>;
function withCards<T extends Base>(t: T) {
  const cards = serverCards(t.store), ran: string[] = [], recovered: string[] = [];
  const outcome: { next: () => ServerCardOutcome | Promise<ServerCardOutcome> } = { next: () => ({ state: "done", result: { ok: 1 } }) };
  for (const kind of KINDS) cards.register({ kind, run: async card => { ran.push(card.decisionId); return await outcome.next() as never; }, recover: async card => { recovered.push(card.decisionId); return await outcome.next() as never; } });
  const ask = <K extends ServerCardKind>(kind: K, extra: Partial<NewServerCard<K>> = {}) => cards.ask({ kind, target: TARGETS[kind] as ServerCardTargets[K],
    ...(kind === "merge" || kind === "push" || kind === "pr" ? { change: CHANGE } : {}), ...extra,
    decision: { projectId: t.project.id, memberId: t.pm.id, who: "총괄", title: `${YES[kind]} 카드`, detail: "내용",
      options: [{ k: "yes", label: YES[kind] }, { k: "no", label: NO[kind], ...(kind === "run_start" || kind === "draft_clear" ? {} : { needsNote: true }) }] } });
  const decision = (id: string) => t.store.requireDecision(id);
  const answers = (id: string) => t.store.listDeliveriesByRef("decision", id, t.project.id).filter(d => d.kind === "answer");
  return { ...t, cards, ran, recovered, outcome, ask, decision, answers };
}
const fixture = async () => withCards(await started());
const codeOf = async (work: () => unknown) => { try { await work(); return null; } catch (e) { return (e as ApiError).code ?? (e as Error).message; } };
const quiet = async (work: () => Promise<void>) => { const warn = spyOn(console, "warn").mockImplementation(() => {}); try { await work(); } finally { warn.mockRestore(); } };

describe("올리기", () => {
  test("규칙 7: 추천은 확인할 것이 없는 merge 에만 둔다. 보통 결재와 같은 모양이고 change 만 더 싣는다", async () => {
    const f = await fixture();
    for (const kind of KINDS) {
      const card = f.ask(kind, { recommend: true });
      expect(card).toMatchObject({ status: "open", rec: kind === "merge" ? "yes" : null });
      expect(card.kind).toBeUndefined();
      if (["merge", "push", "pr"].includes(kind)) expect(card.change).toEqual({ kind: kind as "merge", ...CHANGE, state: "asked" });
      else expect(card).not.toHaveProperty("change");
      expect(f.cards.get(card.id)).toMatchObject({ kind, target: TARGETS[kind], state: "asked", errorCode: null, result: null });
    }
    expect(f.ask("merge").rec).toBeNull();
    expect(f.ask("merge", { recommend: true, change: { ...CHANGE, risks: ["database"] } }).rec).toBeNull();
    expect(f.store.listOpenDecisions(f.project.id).filter(d => d.change)).toHaveLength(5);
    expect(f.cards.list("merge", f.project.id)).toHaveLength(3);
  });

  test("등록하지 않은 종류는 올릴 수 없다. 보통 결재에는 아무것도 더하지 않는다", async () => {
    const t = await started(), cards = serverCards(t.store);
    // 이 판은 다섯 종류를 모두 등록한다. 한 종류를 빼고 본다.
    (cards as unknown as { handlers: Map<string, unknown> }).handlers.delete("push");
    expect(() => cards.ask({ kind: "push", target: TARGETS.push, decision: { projectId: t.project.id, who: "총괄", title: "올리기", options: [{ k: "yes", label: "올리기" }, { k: "no", label: "아니요" }] } })).toThrow("등록하지 않은");
    expect(t.store.listOpenDecisions(t.project.id)).toEqual([]);
    const plain = t.store.createDecision({ projectId: t.project.id, memberId: t.pm.id, who: "총괄", title: "보통 결재", options: [{ k: "yes", label: "네" }], rec: "yes" });
    expect(plain).not.toHaveProperty("change");
    expect(cards.has(plain.id)).toBe(false);
    expect(t.orch.handlesAnswer(plain.id, { choice: "yes" })).toBe(false);
    expect((await t.orch.answerDecision(plain.id, { choice: "yes" })).status).toBe("answered");
  });
});

describe("답", () => {
  test("규칙 1·3: 첫 선택지만 고르면 답을 돌려준 뒤 한 번만 실행하고, 팀장에게 답 글을 보내지 않는다", async () => {
    const f = await fixture();
    for (const kind of ["merge", "push", "pr", "draft_clear"] as const) {
      const card = f.ask(kind), before = f.ran.length;
      let release = () => {};
      f.outcome.next = () => new Promise(resolve => { release = () => resolve({ state: "done", result: { sha: "b" } }); });
      const answered = await f.orch.answerDecision(card.id, { choice: "yes" });
      expect(answered).toMatchObject({ status: "delivered", choice: "yes" });
      expect(f.ran).toHaveLength(before);
      expect(f.cards.get(card.id)?.state).toBe("running");
      // 같은 답을 다시 눌러도 한 번만 돈다.
      await Bun.sleep(5);
      expect((await f.orch.answerDecision(card.id, { choice: "yes" })).status).toBe("delivered");
      release();
      await f.cards.idle();
      expect(await f.orch.answerDecision(card.id, { choice: "yes" })).toMatchObject({ choice: "yes" });
      await f.cards.idle();
      expect(f.ran.slice(before)).toEqual([card.id]);
      expect(f.cards.get(card.id)).toMatchObject({ state: "done", result: { sha: "b" } });
      expect(f.answers(card.id)).toEqual([]);
      expect(await codeOf(() => f.orch.answerDecision(card.id, { choice: "no", note: "다른 답" }))).toBe("decision_already_answered");
    }
  });

  test("규칙 1: 메모나 첨부가 있거나 다른 선택지면 보통 결재처럼 물은 팀장에게 간다", async () => {
    const f = await fixture();
    const cases: AnswerReq[] = [{ choice: "yes", note: "제목만 고쳐서 올려 주세요" }, { choice: "no", note: "버튼 색이 달라요" }, { choice: null, note: "내일 하죠" }];
    for (const req of cases) {
      const card = f.ask("push");
      expect(f.orch.handlesAnswer(card.id, req)).toBe(false);
      expect((await f.orch.answerDecision(card.id, req)).status).toBe("answered");
      expect(f.answers(card.id)).toHaveLength(1);
      expect(f.cards.get(card.id)?.state).toBe("asked");
    }
    const withFile = f.ask("push"), attachment = f.store.createAttachment({ id: "att_1", name: "a.png", mime: "image/png", size: 1, path: "x/a.png" })!;
    await f.orch.answerDecision(withFile.id, { choice: "yes", fileIds: [attachment.id] });
    expect(f.answers(withFile.id)).toHaveLength(1);
    await f.cards.idle();
    expect(f.ran).toEqual([]);
  });

  test("메모로 답한 것을 전달하지 못해 카드가 다시 열리면 그때 눌러도 실행한다", async () => {
    const f = await fixture(), card = f.ask("push");
    await f.orch.answerDecision(card.id, { choice: "no", note: "잠깐만요" });
    f.store.reopenDecision(card.id);
    await f.orch.answerDecision(card.id, { choice: "yes" });
    await f.cards.idle();
    expect(f.ran).toEqual([card.id]);
  });

  test("draft_clear 는 두 선택지 모두 서버가 맡고, '그대로 두기'는 실행하지 않고 닫는다", async () => {
    const f = await fixture(), card = f.ask("draft_clear");
    expect(f.orch.handlesAnswer(card.id, { choice: "no" })).toBe(true);
    expect((await f.orch.answerDecision(card.id, { choice: "no" })).status).toBe("delivered");
    await f.cards.idle();
    expect(f.ran).toEqual([]);
    expect(f.answers(card.id)).toEqual([]);
    expect(f.cards.list("draft_clear", f.project.id)).toMatchObject([{ state: "closed", target: { draftHash: "h1" } }]);
  });

  test("run_start 는 서버가 켜면서 답도 지금처럼 팀장에게 간다. 전달하지 못하면 켜지 않고 도로 놓는다", async () => {
    const f = await fixture(), card = f.ask("run_start");
    expect(await codeOf(() => f.orch.answerDecision(card.id, { choice: "yes", expectedVersion: "2020-01-01T00:00:00.000Z" }))).toBe("decision_changed");
    expect(f.cards.get(card.id)?.state).toBe("asked");
    expect((await f.orch.answerDecision(card.id, { choice: "yes" })).choice).toBe("yes");
    await f.orch.answerDecision(card.id, { choice: "yes" });
    await f.cards.idle();
    expect(f.ran).toEqual([card.id]);
    expect(f.answers(card.id)).toHaveLength(1);
    const declined = f.ask("run_start");
    await f.orch.answerDecision(declined.id, { choice: "no" });
    await f.cards.idle();
    expect(f.answers(declined.id)).toHaveLength(1);
    expect(f.ran).toEqual([card.id]);
  });

  test("추천대로 모두 승인: 추천이 있는 merge 만 실행하고, 추천이 없는 카드는 답이 되지 않는다", async () => {
    const f = await fixture(), merge = f.ask("merge", { recommend: true }), push = f.ask("push");
    await f.orch.answerDecision(merge.id, { batch: true });
    expect(await codeOf(() => f.orch.answerDecision(push.id, { batch: true }))).toBe("decision_answer_empty");
    await f.cards.idle();
    expect(f.ran).toEqual([merge.id]);
  });

  test("규칙 2: 실행기가 연결되지 않아도 merge·push·pr·draft_clear 는 답할 수 있고, run_start 와 메모 답은 지금처럼 막힌다", async () => {
    const f = await fixture(), api = await httpApi(f);
    f.store.setRunnerHealth("core", { ok: false, detail: "꺼짐" });
    for (const kind of KINDS) {
      const card = f.ask(kind), memo = f.ask(kind);
      const response = await api("POST", `/api/decisions/${card.id}/answer`, { choice: "yes" });
      expect(`${kind} ${response.status}`).toBe(`${kind} ${kind === "run_start" ? 409 : 200}`);
      expect((await api("POST", `/api/decisions/${memo.id}/answer`, { choice: "yes", note: "메모" })).status).toBe(409);
    }
    await f.cards.idle();
    expect(f.ran).toHaveLength(4);
  });

  test("바로 대상이 달라졌다고 나와도 답한 요청은 성공으로 받는다. 두 기기가 함께 눌러도 한 번만 돈다", async () => {
    const f = await fixture(), api = await httpApi(f);
    f.outcome.next = () => ({ state: "changed" });
    const card = f.ask("push");
    const both = await Promise.all([1, 2].map(() => api("POST", `/api/decisions/${card.id}/answer`, { choice: "yes" })));
    expect(both.map(r => r.status)).toContain(200);
    await f.cards.idle();
    expect(f.ran).toHaveLength(1);
    expect(f.decision(card.id).status).toBe("open");
  });

  test("대상이 달라져 다시 열린 카드에는 앞 화면을 보고 누른 답이 통하지 않는다. 지금 판을 보고 누르면 실행한다", async () => {
    const f = await fixture(), api = await httpApi(f);
    for (const kind of ["merge", "push", "pr"] as const) {
      const card = f.ask(kind), seen = f.decision(card.id).updatedAt, before = f.ran.length;
      f.outcome.next = () => ({ state: "changed", target: { ...TARGETS[kind], sha: "c".repeat(40) } as never });
      expect((await api("POST", `/api/decisions/${card.id}/answer`, { choice: "yes", expectedVersion: seen })).status).toBe(200);
      await f.cards.idle();
      f.outcome.next = () => ({ state: "done" });
      // 둘째 기기의 옛 화면: 앞 판을 실었든, 판을 싣지 않았든 새 대상에 대한 답이 아니다.
      for (const stale of [{ choice: "yes", expectedVersion: seen }, { choice: "yes" }, { batch: true, choice: "yes" }]) {
        const response = await api("POST", `/api/decisions/${card.id}/answer`, stale);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "decision_changed" });
      }
      await f.cards.idle();
      expect(f.ran).toHaveLength(before + 1);
      expect(f.decision(card.id).status).toBe("open");
      expect((await api("POST", `/api/decisions/${card.id}/answer`, { choice: "yes", expectedVersion: f.decision(card.id).updatedAt })).status).toBe(200);
      await f.cards.idle();
      expect(f.ran).toHaveLength(before + 2);
    }
  });

  test("보관한 프로젝트의 카드는 실행하지 않는다", async () => {
    const f = await fixture(), card = f.ask("push");
    f.store.patchProject(f.project.id, { archived: true });
    expect(f.orch.handlesAnswer(card.id, { choice: "yes" })).toBe(false);
    const api = await httpApi(f);
    expect((await api("POST", `/api/decisions/${card.id}/answer`, { choice: "yes" })).status).toBe(409);
    expect(f.cards.get(card.id)?.state).toBe("asked");
  });
});

describe("결과", () => {
  test("규칙 5: 대상이 달라졌으면 merge·push·pr 은 카드를 다시 열고 까닭을 적는다. 새 대상을 주면 다음 답은 그것에 한다", async () => {
    const f = await fixture();
    for (const kind of ["merge", "push", "pr"] as const) {
      const card = f.ask(kind);
      f.outcome.next = () => ({ state: "changed" });
      await f.orch.answerDecision(card.id, { choice: "yes" });
      await f.cards.idle();
      expect(f.decision(card.id)).toMatchObject({ status: "open", choice: null, lastChoice: "yes", reopenNote: "카드를 올린 뒤 내용이 바뀌어 실행하지 않았습니다. 다시 확인해 주세요", reopenNoteText: { code: "card.server_changed" }, change: { state: "asked" } });
      expect(f.cards.get(card.id)).toMatchObject({ state: "asked", errorCode: "server_card_changed", target: TARGETS[kind] });
    }
    const card = f.ask("push"), next = { ...TARGETS.push, sha: "c".repeat(40) };
    f.outcome.next = () => ({ state: "changed", reason: textRef("card.reopen_undelivered"), target: next, change: { ...CHANGE, files: 5 } });
    await f.orch.answerDecision(card.id, { choice: "yes" });
    await f.cards.idle();
    expect(f.decision(card.id)).toMatchObject({ reopenNote: "전달하지 못했습니다. 다시 결정해 주세요", change: { files: 5 } });
    expect(f.cards.get(card.id)?.target).toEqual(next);
    f.outcome.next = () => ({ state: "done" });
    await f.orch.answerDecision(card.id, { choice: "yes", expectedVersion: f.decision(card.id).updatedAt });
    await f.cards.idle();
    expect(f.cards.get(card.id)).toMatchObject({ state: "done", errorCode: null });
  });

  test("규칙 5: run_start 와 draft_clear 는 다시 열지 않는다", async () => {
    const f = await fixture();
    f.outcome.next = () => ({ state: "changed" });
    const run = f.ask("run_start"), draft = f.ask("draft_clear");
    for (const card of [run, draft]) await f.orch.answerDecision(card.id, { choice: "yes" });
    await f.cards.idle();
    expect(f.cards.get(run.id)).toMatchObject({ state: "failed", errorCode: "server_card_changed" });
    expect(f.cards.get(draft.id)).toMatchObject({ state: "closed", errorCode: "server_card_changed" });
    expect(f.decision(run.id).status).not.toBe("open");
    expect(f.decision(draft.id).status).toBe("delivered");
  });

  test("실패와 예외는 failed 로 적고 change 의 상태가 바뀔 때마다 화면에 알린다", async () => {
    await quiet(async () => {
      const f = await fixture(), card = f.ask("push"), states: string[] = [];
      f.bus.subscribe(event => { if (event.type === "decision" && event.decision.id === card.id) states.push(event.decision.change!.state); });
      f.outcome.next = () => { throw new ApiError(409, "GitHub 이 앞서 있음", "github_remote_ahead"); };
      await f.orch.answerDecision(card.id, { choice: "yes" });
      await f.cards.idle();
      expect(f.cards.get(card.id)).toMatchObject({ state: "failed", errorCode: "github_remote_ahead" });
      expect(states.at(-1)).toBe("failed");
      expect(states).toContain("running");
      const other = f.ask("merge");
      f.outcome.next = () => { throw new Error("고장"); };
      await f.orch.answerDecision(other.id, { choice: "yes" });
      await f.cards.idle();
      expect(f.cards.get(other.id)).toMatchObject({ state: "failed", errorCode: null });
    });
  });

  test("거두기: 열린 카드만 닫는다. 답한 카드는 그대로다", async () => {
    const f = await fixture(), open = f.ask("push"), answered = f.ask("push");
    await f.orch.answerDecision(answered.id, { choice: "yes" });
    await f.cards.idle();
    expect(f.cards.withdraw(open.id, textRef("card.server_changed"))).toBe(true);
    expect(f.decision(open.id)).toMatchObject({ status: "closed", closeKind: "obsolete", closedBy: "시스템" });
    expect(f.decision(open.id)).not.toHaveProperty("change");
    expect(f.cards.withdraw(open.id, textRef("card.server_changed"))).toBe(false);
    expect(f.cards.withdraw(answered.id, textRef("card.server_changed"))).toBe(false);
    expect(f.cards.get(answered.id)?.state).toBe("done");
  });
});

describe("규칙 4: 실행하던 중에 서버가 꺼졌다", () => {
  test("결과로 확인하고 다시 실행하지 않는다. draft_clear 는 확인도 하지 않고 failed 다", async () => {
    const f = await fixture(), made = Object.fromEntries(KINDS.map(kind => [kind, f.ask(kind)])) as Record<ServerCardKind, Decision>, untouched = f.ask("push");
    f.outcome.next = () => new Promise(() => {});
    for (const kind of KINDS) await f.orch.answerDecision(made[kind].id, { choice: "yes" });
    const ran = f.ran.length;
    // 새로 켠 서버: 같은 DB 를 처음부터 읽는다.
    const again = new ServerCards(f.store), recovered: string[] = [];
    for (const kind of KINDS) again.register({ kind, run: async () => { throw new Error("다시 실행하면 안 된다"); },
      recover: async card => { recovered.push(card.kind); return kind === "push" ? { state: "changed" } as never : kind === "pr" ? { state: "failed", errorCode: "github_remote_ahead" } : { state: "done" }; } });
    again.recover();
    await again.idle();
    expect(recovered.sort()).toEqual(["merge", "pr", "push", "run_start"]);
    expect(Object.fromEntries(KINDS.map(kind => [kind, again.get(made[kind].id)!.state]))).toEqual({ merge: "done", push: "asked", pr: "failed", run_start: "done", draft_clear: "failed" });
    expect(f.decision(made.push.id).status).toBe("open");
    expect(again.get(untouched.id)?.state).toBe("asked");
    expect(f.ran.length).toBeGreaterThanOrEqual(ran);
  });

  test("답을 적기 전에 꺼졌으면 도로 놓고, 확인할 기능이 없으면 그대로 둔다", async () => {
    await quiet(async () => {
      const f = await fixture(), open = f.ask("run_start"), push = f.ask("push");
      f.outcome.next = () => new Promise(() => {});
      await f.orch.answerDecision(push.id, { choice: "yes" });
      f.store.db.query("UPDATE server_cards SET state = 'running' WHERE decision_id = ?").run(open.id);
      const again = new ServerCards(f.store);
      again.recover();
      await again.idle();
      expect(again.get(open.id)?.state).toBe("asked");
      expect(again.get(push.id)?.state).toBe("running");
    });
  });
});

describe("비서와 근거", () => {
  test("규칙 6: 비서는 push·pr·run_start·draft_clear 에 답할 수 없다. merge 는 지금 길로 PM 에게 가고 서버가 실행하지 않는다", async () => {
    const f = withCards(await secretaryOn());
    const cards = Object.fromEntries(KINDS.map(kind => [kind, f.ask(kind)])) as Record<ServerCardKind, Decision>;
    const said = f.store.createMessage({ projectId: f.project.id, mine: true, who: "나", kind: "나", body: "네 그렇게 해 주세요" });
    const board = JSON.parse((await f.call(f.secretary, "board", {})).text) as { decisions: { id: string; ownerOnly?: true }[] };
    for (const kind of KINDS) {
      const owner = kind !== "merge";
      expect(board.decisions.find(d => d.id === cards[kind].id)?.ownerOnly).toBe(owner ? true : undefined);
      expect(await codeOf(() => f.orch.answerDecisionAsSecretary(f.secretary, { decisionId: cards[kind].id, choice: "yes", sourceMessageId: said.id }))).toBe(owner ? "owner_only_card" : null);
      expect(f.decision(cards[kind].id).status === "open").toBe(owner);
    }
    await f.cards.idle();
    expect(f.ran).toEqual([]);
    expect(f.answers(cards.merge.id)).toHaveLength(1);
    expect(f.cards.get(cards.merge.id)?.state).toBe("asked");
  });

  test("규칙 8: 누른 버튼 글은 다른 일의 허락이 되지 않는다. 메모는 대표 말이고, 보통 결재와 서버가 하지 않은 merge 는 지금 그대로다", async () => {
    const f = await fixture(), quote = (text: string) => f.orch.findQuoteSource(f.project.id, text)?.id ?? null;
    for (const kind of KINDS) {
      const card = f.ask(kind);
      await f.orch.answerDecision(card.id, { choice: "yes" });
      await f.cards.idle();
      expect(quote(YES[kind])).toBeNull();
    }
    const push = f.ask("push");
    await f.orch.answerDecision(push.id, { choice: "yes", note: "오늘 저녁에 올려도 됩니다" });
    expect(quote("올리기")).toBeNull();
    expect(quote("오늘 저녁에 올려도 됩니다")).toBe(push.id);
    const merge = f.ask("merge");
    await f.orch.answerDecision(merge.id, { choice: "yes", note: "문구는 다음에 고치죠" });
    expect(quote("합치기")).toBe(merge.id);
    const plain = f.store.createDecision({ projectId: f.project.id, memberId: f.pm.id, who: "총괄", title: "보통 결재", options: [{ k: "a", label: "올리기" }] });
    await f.orch.answerDecision(plain.id, { choice: "a" });
    expect(quote("올리기")).toBe(plain.id);
  });
});
