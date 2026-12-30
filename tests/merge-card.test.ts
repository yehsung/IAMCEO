// 0.4.0(S5) 반영 카드: 총괄(PM)이 team_merge(ask: true) 로 올리고 대표가 누르면 서버가 반영한다(server/cards/merge.ts). 임시 저장소와 진짜 git 으로 본다.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangeSet, Decision, FileDiff } from "../shared/types.ts";
import { listAgentTools } from "../server/agent-tools.ts";
import { capabilities } from "./fixtures/capabilities.ts";
import { serverCards } from "../server/server-cards.ts";
import { api, commit, git, head, mergeWorld, ok, until, write, type MergeWorld } from "./merge-fixture.ts";

setDefaultTimeout(60_000);
const ready = capabilities(), closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

async function world(opts: Parameters<typeof mergeWorld>[1] = {}) {
  const t = await mergeWorld(closers, opts), pay = await t.add("결제 연동", "pay"), http = await api(closers, t), cards = serverCards(t.store);
  const pm = () => t.store.getConductor(t.project.id)!;
  const ask = (summary = "결제 버튼이 새로 생깁니다") => t.call(pm(), "team_merge", { member: "pay", ask: true, summary });
  const open = () => t.store.listDecisions(t.project.id).filter(d => d.status === "open");
  const card = () => { expect(open()).toHaveLength(1); return open()[0]!; };
  const answer = (decision: Decision, body: Record<string, unknown> = { choice: "merge" }) => http("POST", `/api/decisions/${decision.id}/answer`, { expectedVersion: decision.updatedAt, ...body });
  const press = async (decision: Decision) => { const response = await answer(decision); expect(response.status).toBe(200); await cards.idle(); return t.store.requireDecision(decision.id); };
  /** 이어서 넣은 안내까지 다 읽고 쉴 때까지. 깨우는 글은 되돌리기 지점을 저장한 뒤에 들어가므로 줄에 남은 것도 기다린다. */
  const rest = async () => { do { if (t.runner.isBusy(pay.member.id)) await t.endTurn(pay.member); await Bun.sleep(60); } while (t.runner.isBusy(pay.member.id) || t.store.requireMember(pay.member.id).status === "working" || t.store.listPending(pay.member.id).some(d => d.wake)); };
  const told = (id: string) => t.notes(pm()).filter(n => n.kind === "system" && n.text.includes(`#${id}`));
  return { ...t, ...pay, cards, pm, ask, open, card, answer, press, rest, told };
}
/** 비서 모드를 켠 판. request 는 대표 글 → 비서의 요청 → PM 이 맡김. */
async function secretary() {
  const t = await world();
  await t.orch.setSecretaryMode(t.project.id, { enabled: true });
  await until(() => t.store.getAppliedConfig(t.pm().id)?.roleMode === "pm" && !t.runner.isBusy(t.pm().id), "PM 다시 열기");
  const seat = () => t.store.getSecretary(t.project.id)!;
  const request = async (text: string) => {
    const said = await t.orch.sendUserMessage(t.project.id, { text });
    await Bun.sleep(5);
    const { request } = await t.orch.createOwnerRequest(seat(), { sourceMessageIds: [said.id] });
    await Bun.sleep(5);
    expect((await t.call(t.pm(), "team_assign", { member: "pay", text, request_id: request.id })).isError).toBeFalsy();
    await t.rest();
    return request;
  };
  const cancel = async (id: string) => {
    t.store.patchWorktree(t.wt.id, { lastAhead: 1, lastCheckedAt: Date.now() });
    const said = await t.orch.sendUserMessage(t.project.id, { text: "그 일은 그만둬 주세요" });
    await t.orch.cancelOwnerRequest(seat(), { requestId: id, sourceMessageIds: [said.id] });
    expect(t.orch.ownerRequest(t.project.id, id).stage).toBe("dropped");
  };
  return { ...t, request, cancel };
}
/** PM 에게 돌려주고 카드를 만들지 않는다. */
const refused = async (t: { ask(): Promise<{ text: string; isError?: boolean }>; open(): Decision[] }, words: string) => {
  const asked = await t.ask();
  expect([asked.isError, t.open()]).toEqual([true, []]);
  expect(asked.text).toContain(words);
};
const mergedOnce = (t: MergeWorld) => ok(t.work, "rev-list", "--merges", "--count", "HEAD");

test("카드를 올리면 본판은 그대로이고, 대표가 누르면 서버가 한 번만 반영하고 PM 을 깨운다. 대표에게 새 글은 없다", async () => {
  const t = await world();
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제 버튼");
  const base = head(t.work), asked = await t.ask();
  expect(asked.isError).toBeFalsy();
  expect(head(t.work)).toBe(base);
  const card = t.card();
  expect(card).toMatchObject({ title: "결제 연동의 작업을 합칠까요?", memberId: t.lead.id, rec: "merge", change: { kind: "merge", source: t.wt.id, files: 1, risks: [], state: "asked" } });
  expect(card.change!.key).toStartWith("merge:");
  expect(card.detail).toContain("결제 버튼이 새로 생깁니다");
  expect(card.options).toMatchObject([{ k: "merge", label: "합치기" }, { k: "fix", label: "고칠 게 있어요", needsNote: true }]);
  expect(asked.text).toContain(`#${card.id}`);
  expect(t.store.requireMember(t.lead.id).status).toBe("waiting");

  const messages = t.store.listMessages(t.project.id).length;
  const both = await Promise.all([t.answer(card), t.answer(card)]);
  expect(both.map(r => r.status)).toEqual([200, 200]);
  await t.cards.idle();
  expect(mergedOnce(t)).toBe("1");
  expect(t.store.requireDecision(card.id)).toMatchObject({ status: "delivered", change: { state: "done" } });
  expect(t.store.getWorktree(t.wt.id)).toMatchObject({ mergeCommit: head(t.work), mergeStartedAt: null });
  expect(t.told(card.id)).toHaveLength(1);
  expect(t.told(card.id)[0]).toMatchObject({ wake: 1 });
  expect(t.told(card.id)[0]!.text).toContain("반영했습니다");
  expect(t.notes(t.lead).filter(n => n.kind === "answer")).toEqual([]);
  expect(t.store.listMessages(t.project.id)).toHaveLength(messages);
  // 누른 버튼 글을 다음 반영의 허락으로 쓸 수 없다.
  commit(t.wt.path, { "next.ts": "1\n" }, "다음");
  expect((await t.call(t.lead, "team_merge", { member: "pay", user_quote: "합치기" })).isError).toBe(true);
});

test("카드를 올린 뒤 커밋이 늘면 반영하지 않고 다시 연다. 새 카드는 앞 카드를 닫고 잇는다. 본판이 앞서 나간 것은 막지 않는다", async () => {
  const t = await world();
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  await t.ask();
  const first = t.card(), base = head(t.work);
  commit(t.wt.path, { "more.ts": "1\n" }, "더");
  const again = await t.press(first);
  expect(again.status).toBe("open");
  expect(again.reopenNote).toContain("작업이 더 들어와");
  expect(head(t.work)).toBe(base);
  expect(t.told(first.id)[0]).toMatchObject({ wake: 1 });
  // 다시 눌러도 같은 까닭으로 열린다.
  await t.press(again);
  expect(head(t.work)).toBe(base);

  await t.ask("결제 버튼과 영수증");
  const second = t.card();
  expect(second).toMatchObject({ replaces: first.id });
  expect(t.store.requireDecision(first.id)).toMatchObject({ status: "closed", replacedBy: second.id });
  const target = head(t.wt.path);
  commit(t.work, { "main.txt": "본판\n" }, "본판이 앞서 감");
  await t.press(second);
  expect(git(t.work, "merge-base", "--is-ancestor", target, "HEAD").code).toBe(0);
  expect((await t.answer(first)).status).toBe(409);
  expect(mergedOnce(t)).toBe("1");
});

test("충돌·커밋 안 한 변경이면 카드를 만들지 않는다. 올린 뒤 생긴 것이면 실패로 적고 PM 을 깨운다. 일하는 중이면 다시 연다", async () => {
  const t = await world({ files: { "a.txt": "처음\n" } });
  write(t.wt.path, { "a.txt": "팀장\n" });
  const dirty = await t.ask();
  expect([dirty.isError, t.open()]).toEqual([true, []]);
  commit(t.wt.path, { "a.txt": "팀장\n" }, "고침");
  await t.ask();
  const card = t.card();
  await t.orch.sendUserMessage(t.project.id, { text: "하나 더 봐 주세요", targetMemberId: t.member.id });
  await until(() => t.runner.isBusy(t.member.id), "일 시작");
  const busy = await t.press(card);
  expect(busy.status).toBe("open");
  expect(busy.reopenNote).toContain("결제 연동이 일하는 중");
  await t.rest();
  const base = commit(t.work, { "a.txt": "본판\n" }, "본판");
  await t.press(busy);
  expect(t.store.requireDecision(card.id)).toMatchObject({ status: "delivered", change: { state: "failed" } });
  expect(head(t.work)).toBe(base);
  expect(git(t.work, "status", "--porcelain").out).toBe("");
  expect(t.told(card.id).at(-1)).toMatchObject({ wake: 1 });
  expect(t.told(card.id).at(-1)!.text).toContain("a.txt");
  const conflict = await t.ask();
  expect([conflict.isError ?? false, t.open()]).toEqual([false, []]);
  expect(conflict.text).toContain("a.txt");
});

test("본판에 저장하지 않은 글이 같은 파일이면 덮지 않는다", async () => {
  const t = await world({ files: { "a.txt": "처음\n" } });
  commit(t.wt.path, { "a.txt": "팀장\n" }, "고침");
  await t.ask();
  const card = t.card(), base = head(t.work);
  writeFileSync(join(t.work, "a.txt"), "대표가 고치던 글\n");
  await t.press(card);
  expect(head(t.work)).toBe(base);
  expect(await Bun.file(join(t.work, "a.txt")).text()).toBe("대표가 고치던 글\n");
  expect(t.store.requireDecision(card.id).change!.state).not.toBe("done");
});

test("메모로 답하면 PM 에게 그대로 간다. 확인할 것이 있으면 추천이 없다", async () => {
  const t = await world();
  commit(t.wt.path, { "db/migrations/2.sql": "alter table a add b\n" }, "표 바꿈");
  await t.ask();
  const card = t.card(), base = head(t.work);
  expect(card.rec).toBeNull();
  expect(card.change!.risks).toContain("database");
  expect(card.detail).toContain("확인할 것: DB 구조");
  expect((await t.answer(card, { choice: "fix" })).status).toBe(400);
  expect((await t.answer(card, { choice: "fix", note: "표 이름을 바꿔 주세요" })).status).toBe(200);
  await t.cards.idle();
  expect(head(t.work)).toBe(base);
  expect(t.notes(t.lead).filter(n => n.kind === "answer").map(n => n.text).join()).toContain("표 이름을 바꿔 주세요");
});

test("카드 말고 대표 원문으로 반영했거나 작업본을 정리하면 열린 카드를 거둔다", async () => {
  const t = await world();
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  await t.ask();
  const card = t.card();
  await t.orch.sendUserMessage(t.project.id, { text: "결제 그냥 반영해 주세요" });
  expect((await t.call(t.lead, "team_merge", { member: "pay", user_quote: "결제 그냥 반영해 주세요" })).isError).toBeFalsy();
  expect(t.store.requireDecision(card.id).status).toBe("closed");
  commit(t.wt.path, { "next.ts": "1\n" }, "다음");
  await t.ask();
  const next = t.card();
  await t.orch.closeMember(t.member.id);
  await until(() => t.store.getWorktree(t.wt.id)?.state === "kept", "남은 작업본");
  await t.orch.archiveWorktree(t.project.id, t.wt.id, true);
  expect(t.store.requireDecision(next.id).status).toBe("closed");
});

test("비서 모드: 카드를 올린 뒤 취소한 요청이 있으면 반영하지 않고, 이어진 요청이 늘었으면 다시 연다", async () => {
  const t = await secretary();
  const first = await t.request("결제 버튼 만들어 주세요");
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  await t.ask();
  const card = t.card(), base = head(t.work);
  await t.request("환불 버튼도 만들어 주세요");
  const reopened = await t.press(card);
  expect([reopened.status, head(t.work)]).toEqual(["open", base]);
  await t.ask("결제와 환불");
  const second = t.card();
  await t.cancel(first.id);
  await t.press(second);
  expect(head(t.work)).toBe(base);
  expect(t.store.requireDecision(second.id)).toMatchObject({ status: "delivered", change: { state: "failed" } });
  expect(t.told(second.id).at(-1)!.text).toContain("취소한 요청");
  // 취소한 일이 들어 있음을 알고 누르면 반영한다.
  await t.ask("결제와 환불");
  const third = t.card();
  expect(third.rec).toBeNull();
  expect(third.detail).toContain("취소한 일의 변경 사항도 들어 있습니다: ");
  await t.press(third);
  expect(mergedOnce(t)).toBe("1");
  expect(ok(t.work, "log", "-1", "--format=%B")).toContain(`IAMCEO-Request: ${first.id}`);
});

/** 비서의 요청을 맡은 팀장이 하던 턴에 끝냈다고 보고하고, PM 이 그 보고를 읽는 턴까지. PM 이 그 뒤에 받은 글을 준다. */
async function reported() {
  const t = await secretary();
  if (t.runner.isBusy(t.pm().id)) await t.endTurn(t.pm());
  const said = await t.orch.sendUserMessage(t.project.id, { text: "결제 버튼 만들어 주세요" });
  await Bun.sleep(5);
  const { request } = await t.orch.createOwnerRequest(t.store.getSecretary(t.project.id)!, { sourceMessageIds: [said.id] });
  await until(() => t.runner.isBusy(t.pm().id), "PM 이 요청을 받음");
  expect((await t.call(t.pm(), "team_assign", { member: "pay", text: "결제 버튼 만들어 주세요", request_id: request.id })).isError).toBeFalsy();
  await t.endTurn(t.pm());
  await until(() => t.runner.isBusy(t.member.id), "팀장이 일을 받음");
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  const from = t.notes(t.pm()).length;
  expect((await t.call(t.member, "post", { kind: "완료", title: "결제 버튼을 만들었습니다", body: "시험을 돌렸습니다" })).isError).toBeFalsy();
  await t.endTurn(t.member);
  expect(t.orch.ownerRequest(t.project.id, request.id).stage).toBe("reported");
  // 앞 턴이 아직 돌고 있으면 끝내야 보고가 들어간다.
  const got = () => t.runner.sent.some(x => x.memberId === t.pm().id && x.text.includes("[보고 결제 연동]"));
  for (let i = 0; i < 5 && !got(); i++) { if (t.runner.isBusy(t.pm().id)) await t.endTurn(t.pm()); await Bun.sleep(50); }
  await until(() => got() && t.runner.isBusy(t.pm().id), "PM 이 보고를 받음");
  return { ...t, request, since: () => t.notes(t.pm()).slice(from).map(n => n.text) };
}

test("비서 모드: 보고를 받고 카드를 올렸으면 대표에게 알리라고 다시 묻지 않는다. 비서가 옮긴 '반영하기'는 PM 이 직접 합치게 적는다", async () => {
  const t = await reported();
  expect((await t.ask()).text).toContain("말로 답하면");
  const card = t.card();
  await t.endTurn(t.pm());
  await Bun.sleep(80);
  expect(t.since().filter(x => x.includes("보고 보완"))).toEqual([]);
  expect(t.orch.ownerRequest(t.project.id, t.request.id).stage).toBe("reported");

  const said = await t.orch.sendUserMessage(t.project.id, { text: "좋아 넣어줘" });
  await t.orch.answerDecisionAsSecretary(t.store.getSecretary(t.project.id)!, { decisionId: card.id, choice: "merge", sourceMessageId: said.id });
  await t.cards.idle();
  const answer = t.notes(t.pm()).filter(n => n.kind === "answer").at(-1)!.text;
  expect(answer).toContain('대표 원문 "좋아 넣어줘"');
  expect(answer).toContain("이 답은 서버가 반영하지 않는다");
  expect(mergedOnce(t)).toBe("0");
  expect((await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "좋아 넣어줘" })).isError).toBeFalsy();
  expect(mergedOnce(t)).toBe("1");
});

/** 비서가 대표 말을 카드의 답으로 옮긴다. */
const relay = async (t: Awaited<ReturnType<typeof reported>>, card: Decision, text: string, choice = "merge") => {
  const said = await t.orch.sendUserMessage(t.project.id, { text });
  await t.orch.answerDecisionAsSecretary(t.store.getSecretary(t.project.id)!, { decisionId: card.id, choice, sourceMessageId: said.id, ...(choice === "fix" ? { note: text } : {}) });
  await t.cards.idle();
};

test("비서 모드: 말로 답한 카드도 카드에 적힌 커밋까지만 허락한 것이다. 그 뒤 커밋이 늘었으면 합치지 않고 새 카드를 올리게 한다", async () => {
  const t = await reported();
  await t.ask();
  const card = t.card();
  commit(t.wt.path, { "migrations/001_drop.sql": "drop\n" }, "표 지우기");
  await relay(t, card, "좋아 넣어줘");
  const tried = await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "좋아 넣어줘" });
  expect(tried.isError).toBe(true);
  expect(tried.text).toContain("새 카드를 올립니다");
  expect(mergedOnce(t)).toBe("0");
  await t.ask();
  await relay(t, t.card(), "응 그것도 넣어줘");
  expect((await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "응 그것도 넣어줘" })).isError).toBeFalsy();
  expect(mergedOnce(t)).toBe("1");
});

test("비서 모드: 다른 브랜치에 넣는 카드에 말로 답해도 그 브랜치에 합친다. 그 뒤 폴더가 옮겨 갔으면 합치지 않는다", async () => {
  const t = await reported(), main = ok(t.work, "branch", "--show-current");
  ok(t.work, "branch", "feature");
  commit(t.work, { "main.ts": "1\n" }, "본판 일");
  ok(t.work, "checkout", "-q", "feature");
  expect((await t.ask()).isError).toBeFalsy();
  const card = t.card();
  expect(card.detail).toContain("feature");
  await relay(t, card, "좋아 넣어줘");
  ok(t.work, "checkout", "-q", main);
  const moved = await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "좋아 넣어줘" });
  expect([moved.isError, moved.text.includes("feature")]).toEqual([true, true]);
  ok(t.work, "checkout", "-q", "feature");
  expect((await t.call(t.pm(), "team_merge", { member: "pay", user_quote: "좋아 넣어줘" })).isError).toBeFalsy();
  expect(mergedOnce(t)).toBe("1");
});

test("비서 모드: 카드를 눌러 합쳐진 뒤 PM 이 완료를 알리지 않고 턴을 끝내면 한 번 묻는다", async () => {
  const t = await reported();
  await t.ask();
  const card = t.card();
  await t.endTurn(t.pm());
  await t.press(card);
  await until(() => t.runner.isBusy(t.pm().id), "합쳤다는 글로 깸");
  expect(t.orch.ownerRequest(t.project.id, t.request.id).stage).toBe("reported");
  await t.endTurn(t.pm());
  await until(() => t.since().some(x => x.includes("보고 보완") && x.includes(t.request.id)), "알리라는 글");
});

test("비서 모드: 보고를 받고 카드도 알림도 없이 턴을 끝내면 지금처럼 한 번 묻는다", async () => {
  const t = await reported();
  await t.endTurn(t.pm());
  await until(() => t.since().some(x => x.includes("보고 보완") && x.includes(t.request.id)), "알리라는 글");
});

test("실행하던 중에 서버가 꺼졌으면 본판을 보고 정한다: 들어 있으면 끝, 아니면 다시 연다. 다시 반영하지 않는다", async () => {
  const t = await world();
  const target = commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  await t.ask();
  const card = t.card(), base = head(t.work);
  const died = () => { t.store.setDecisionStatus(card.id, "delivered"); t.db.run("UPDATE server_cards SET state = 'running' WHERE decision_id = ?", [card.id]); };
  died();
  // 반영 일지가 남아 있으면(그 git 이 아직 도는 중) 정리될 때까지 기다린다.
  t.store.patchWorktree(t.wt.id, { mergeStartedAt: Date.now(), mergeTarget: target });
  t.cards.recover();
  await Bun.sleep(100);
  expect(t.cards.get(card.id)!.state).toBe("running");
  t.store.patchWorktree(t.wt.id, { mergeStartedAt: null, mergeTarget: null });
  await t.cards.idle();
  expect(t.store.requireDecision(card.id)).toMatchObject({ status: "open", change: { state: "asked" } });
  expect(head(t.work)).toBe(base);

  died();
  ok(t.work, "merge", "-q", "--no-ff", "-m", "반영", target);
  t.cards.recover();
  await t.cards.idle();
  expect(t.store.requireDecision(card.id)).toMatchObject({ status: "delivered", change: { state: "done" } });
  expect(mergedOnce(t)).toBe("1");
  expect(t.told(card.id).at(-1)).toMatchObject({ wake: 1 });
});

test("근거가 없으면 카드를 올리는 길을 알려 준다. 준비되기 전에는 도구·안내·지침이 그대로다", async () => {
  const t = await world();
  commit(t.wt.path, { "pay.ts": "1\n" }, "결제");
  const tool = () => listAgentTools(t.lead, t.orch).find(x => x.name === "team_merge")!;
  const role = () => (t.orch as unknown as { rulesFor(m: unknown, p: unknown): string }).rulesFor(t.lead, t.project);
  const refused = async () => (await t.call(t.lead, "team_merge", { member: "pay" })).text;
  expect(Object.keys((tool().inputSchema as { properties: object }).properties)).toEqual(expect.arrayContaining(["ask", "summary"]));
  expect(await refused()).toContain("team_merge(ask: true, summary)");
  expect(role()).toContain("반영 카드를 올리고");
  expect(role()).toContain("충돌 예상");
  for (const args of [{ ask: true }, { ask: true, summary: " " }, { ask: true, summary: "글", user_quote: "반영" }, { ask: true, summary: "글", large: true }, { summary: "글" }]) {
    expect((await t.call(t.lead, "team_merge", { member: "pay", ...args })).isError).toBe(true);
  }
  ready.mergeCards = false;
  expect(Object.keys((tool().inputSchema as { properties: object }).properties)).not.toContain("ask");
  expect(await refused()).not.toContain("ask: true");
  expect(role()).not.toContain("반영 카드");
  expect((await t.ask()).isError).toBe(true);
  expect(t.open()).toEqual([]);
});

test("카드의 파일 수·확인할 것·바뀐 파일은 반영할 커밋의 것이다. 작업 폴더에 다른 것이 있어도 '바뀐 파일 보기'는 그 커밋을 보인다", async () => {
  const t = await world(), http = await api(closers, t);
  commit(t.work, { "main.txt": "본판\n" }, "본판이 앞서 감");
  commit(t.wt.path, { "one.ts": "1\n" }, "하나");
  const target = commit(t.wt.path, { "db/migrations/2.sql": "drop table a;\n" }, "둘");
  const asked = await t.ask(), card = t.card();
  expect(card).toMatchObject({ rec: null, change: { files: 2, risks: ["database"] } });
  expect(card.detail).toContain("바뀐 파일 2개, 커밋 2개");
  expect(asked.text).toContain("파일 2, 커밋 2");
  const key = card.change!.key, scope = key.slice(0, key.lastIndexOf("."));
  expect(scope).toEndWith(`-${target}`);
  // 카드를 올린 뒤 작업 폴더가 달라져도 카드의 key 는 그대로 통한다.
  ok(t.wt.path, "checkout", "-q", "-b", "other", "HEAD~1");
  write(t.wt.path, { "shown.ts": "1\n" });
  const set = async () => await (await http("GET", `changes/${t.wt.id}?scope=${scope}`)).json() as ChangeSet;
  expect(await set()).toMatchObject({ key, total: 2, files: [{ path: "db/migrations/2.sql", risks: ["database"] }, { path: "one.ts" }] });
  expect((await set()).commits.map(c => c.subject)).toEqual(["둘", "하나"]);
  expect((await set()).source.scopes).toEqual(["all", "open"]);
  const file = await (await http("GET", `changes/${t.wt.id}/file?key=${key}&path=db/migrations/2.sql`)).json() as FileDiff;
  expect(file.hunks[0]!.lines.map(l => l.s)).toEqual(["drop table a;"]);
  const review = await http("POST", "changes/review", { id: "r1", source: t.wt.id, scope, key, items: [{ path: "one.ts", side: "new", line: 1, text: "이름을 바꿔 주세요" }] });
  expect([review.status, (await set()).reviews]).toMatchObject([200, [{ path: "one.ts", state: "same" }]]);
  for (const bad of ["merge:x-y", `merge:${target}`, `merge:--all-${target}`]) expect((await http("GET", `changes/${t.wt.id}?scope=${encodeURIComponent(bad)}`)).status).toBe(400);
  expect((await http("GET", `changes/project?scope=${scope}`)).status).toBe(404);
  // 다른 브랜치에 서 있는 채로 누르면 반영하지 않고 PM 에게 돌려준다.
  await t.rest();
  rmSync(join(t.wt.path, "shown.ts"));
  const base = head(t.work);
  await t.press(card);
  expect(head(t.work)).toBe(base);
  expect(t.cards.get(card.id)).toMatchObject({ state: "failed", errorCode: "merge_head_moved" });
  expect(t.told(card.id).at(-1)).toMatchObject({ wake: 1 });
});

test("작업본이 자기 브랜치에 있지 않거나 rebase·bisect 중이면 카드를 만들지 않는다. 대표 원문으로 하는 반영은 전과 같다", async () => {
  const t = await world(), branch = t.wt.branch;
  commit(t.wt.path, { "one.ts": "1\n" }, "하나");
  commit(t.wt.path, { "db/migrations/2.sql": "drop table a;\n" }, "둘");
  commit(t.wt.path, { "three.ts": "1\n" }, "셋");
  const base = head(t.work), back = () => ok(t.wt.path, "checkout", "-q", branch);
  ok(t.wt.path, "checkout", "-q", "--detach", "HEAD~1");
  await refused(t, "자기 브랜치에 있지 않거나");
  back();
  // 브랜치에 선 채로 시작만 한 bisect 도 끝난 것이 아니다.
  ok(t.wt.path, "bisect", "start");
  await refused(t, "BISECT_LOG");
  ok(t.wt.path, "bisect", "reset");
  ok(t.wt.path, "bisect", "start", "HEAD", "main");
  await refused(t, "BISECT_LOG");
  ok(t.wt.path, "bisect", "reset");
  expect(git(t.wt.path, "rebase", "-x", "false", "main").code).not.toBe(0);
  await refused(t, "rebase-merge");
  ok(t.wt.path, "rebase", "--abort");
  ok(t.wt.path, "checkout", "-q", "-b", "shown", "main");
  commit(t.wt.path, { "shown.ts": "1\n" }, "보이는 것");
  await refused(t, "shown");
  expect(head(t.work)).toBe(base);
  await t.orch.sendUserMessage(t.project.id, { text: "결제 그냥 반영해 주세요" });
  expect((await t.call(t.lead, "team_merge", { member: "pay", user_quote: "결제 그냥 반영해 주세요" })).isError).toBeFalsy();
  back();
  commit(t.wt.path, { "four.ts": "1\n" }, "넷");
  await t.ask();
  expect(t.card().change!.files).toBe(1);
});

test("확인할 것을 읽지 못하면 '확인할 것 없음'으로 보이는 카드를 만들지 않고 PM 에게 돌려준다", async () => {
  const t = await world();
  commit(t.wt.path, { "db/migrations/2.sql": "drop table a;\n" }, "표 지움");
  const config = join(t.work, ".git", "config"), before = readFileSync(config, "utf8");
  writeFileSync(config, `${before}\n[filter "a=b"]\n\tclean = cat\n`);
  await refused(t, "바뀐 파일을 읽지 못했습니다");
  writeFileSync(config, before);
  await t.ask();
  expect(t.card().change!.risks).toEqual(["database"]);
});

test("서버가 거둔 반영 카드는 다시 열 수 없고, 그 버튼 글도 근거가 되지 않는다", async () => {
  const t = await world(), http = await api(closers, t);
  const reopen = async (id: string) => { const r = await http("POST", `/api/decisions/${id}/reopen`); return [r.status, (await r.json() as { code?: string }).code]; };
  commit(t.wt.path, { "a.ts": "1\n" }, "하나");
  await t.ask("a 만 바뀝니다");
  const first = t.card();
  commit(t.wt.path, { "b.ts": "1\n" }, "둘");
  await t.ask("a 와 b 가 바뀝니다");
  const second = t.card(), base = head(t.work);
  expect(await reopen(first.id)).toEqual([409, "server_card_withdrawn"]);
  expect(t.open().map(d => d.id)).toEqual([second.id]);
  // 다른 길로 다시 열렸더라도 그 버튼 글은 다른 반영의 허락이 아니다.
  t.store.reopenDecision(first.id);
  await t.answer(t.store.requireDecision(first.id));
  await t.cards.idle();
  expect((await t.call(t.lead, "team_merge", { member: "pay", user_quote: "합치기" })).isError).toBe(true);
  expect(head(t.work)).toBe(base);
  await t.press(second);
  expect(mergedOnce(t)).toBe("1");
});

test("PM 이 닫은 반영 카드는 다시 열 수 있고, 누르면 대상을 다시 본다. 같은 작업본의 새 카드가 열려 있으면 다시 열 수 없다", async () => {
  const t = await world(), http = await api(closers, t);
  const reopen = async (id: string) => (await http("POST", `/api/decisions/${id}/reopen`)).status;
  const close = (id: string) => t.store.closeDecision(id, { kind: "obsolete", reason: "잠시 미룸", by: "총괄" });
  commit(t.wt.path, { "a.ts": "1\n" }, "하나");
  await t.ask();
  const first = t.card();
  close(first.id);
  await t.ask();
  const second = t.card();
  expect(await reopen(first.id)).toBe(409);
  close(second.id);
  expect(await reopen(first.id)).toBe(200);
  commit(t.wt.path, { "b.ts": "1\n" }, "둘");
  const base = head(t.work);
  expect((await t.press(t.store.requireDecision(first.id))).status).toBe("open");
  expect(head(t.work)).toBe(base);
});

test("터미널에서 이미 합친 카드를 누르면 다시 반영하지 않고 끝내며, PM 을 깨워 알린다", async () => {
  const t = await world(), target = commit(t.wt.path, { "a.ts": "1\n" }, "하나");
  await t.ask();
  const card = t.card();
  ok(t.work, "merge", "-q", "--no-ff", "-m", "직접", target);
  const base = head(t.work);
  await t.press(card);
  expect(head(t.work)).toBe(base);
  expect(t.store.requireDecision(card.id).change!.state).toBe("done");
  expect(t.told(card.id)).toHaveLength(1);
  expect(t.told(card.id)[0]).toMatchObject({ wake: 1 });
  expect(t.told(card.id)[0]!.text).toContain("이미 본판에 들어 있어");
});
