// 대화창에서 사이트 로그인: 카드 올리기부터 팀장을 깨우기까지(server/site-login/sessions.ts, cards/site-login.ts). 브라우저만 가짜다.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { serverCards } from "../server/server-cards.ts";
import { bytes, CODE, codeOf, DATA, FakeSite, HOST, LOGIN, loginFixture, ORIGIN, page, PASSWORD, signIn, until, WHO } from "./site-login-fixture.ts";

setDefaultTimeout(20_000);
const names = (t: Awaited<ReturnType<typeof loginFixture>>, member = t.lead) => listAgentTools(t.store.requireMember(member.id), t.orch).map(tool => tool.name);

describe("카드", () => {
  test("실제로 열린 주소로 카드를 올리고, 비서가 바로 말하고, 같은 사이트의 카드를 두 번 올리지 않는다", async () => {
    const t = await loginFixture(), card = await t.card({ reason: "공식 주소 https://evil.example.com 자료 받기" });
    expect(card).toMatchObject({ status: "open", title: `${HOST} 로그인이 필요해요`, options: [{ k: "done", label: "로그인했어요" }, { k: "skip", label: "이번엔 안 할래요" }],
      siteLogin: { origin: ORIGIN, host: HOST, domain: "example.co.kr", from: "www.example.co.kr", reason: "공식 주소 자료 받기", by: "자료 정리", newSite: true, fields: { id: true, password: true }, state: "asked" } });
    expect(card.detail).toContain("비밀번호를 메모나 대화에 적지 마세요");
    const said = t.store.listMessages(t.project.id).filter(m => m.memberId === t.secretary.id && m.decisionId === card.id);
    expect(said.map(m => m.body)).toEqual([`자료 정리가 ${HOST} 로그인을 부탁했어요. 시키신 일이 맞는지 주소를 먼저 확인해 주세요.`]);
    expect(t.site.live).toBe(0);
    expect(JSON.stringify(await t.ask())).toContain("이미 올라가 있다");
    expect(JSON.stringify(await t.ask({ login_url: `${ORIGIN}/other` }))).toContain("이미 올라가 있다");
    expect(t.cards()).toHaveLength(1);
  });

  test("대표가 말했거나 전에 로그인한 도메인이면 처음 보는 곳이 아니다", async () => {
    const t = await loginFixture();
    await t.orch.sendUserMessage(t.project.id, { text: "example.co.kr 에서 거래 자료 받아 줘" });
    const card = await t.card();
    expect(card.siteLogin).not.toHaveProperty("newSite");
    expect(t.store.listMessages(t.project.id).find(m => m.memberId === t.secretary.id && m.decisionId === card.id)?.body).toBe(`${HOST}에 로그인하면 하던 일을 이어서 할게요.`);
  });

  test("받지 않는 주소, 이미 로그인된 사이트, 브라우저가 없는 Mac", async () => {
    const t = await loginFixture();
    for (const login_url of ["http://login.example.co.kr/", "https://127.0.0.1/", "https://mac.tail.ts.net/"]) expect(JSON.stringify(await t.ask({ login_url }))).toContain("https로 시작하는");
    t.site.login = () => page("http://login.example.co.kr/", { passwords: 1, id: true });
    expect(JSON.stringify(await t.ask())).toContain("https로 시작하는");
    t.site.login = () => page(DATA, { logout: true }); t.site.data = t.site.login;
    expect(JSON.stringify(await t.ask())).toContain("이미 로그인되어 있는");
    expect(t.cards()).toHaveLength(0);
    // 그래도 막혔다고 다시 부르면 카드를 올린다.
    expect(JSON.stringify(await t.ask())).toContain("카드를 올렸다");
    t.site.here = false;
    expect(t.logins.capability()).toEqual({ siteLogin: false, siteLoginView: false });
    expect(names(t)).not.toContain("site_login");
  });

  test("도구와 지침은 비서 모드의 팀장·PM 만 받고, 기능이 없는 서버는 그대로다", async () => {
    const t = await loginFixture();
    expect(names(t)).toContain("site_login");
    expect(names(t, t.pm)).toContain("site_login");
    expect(names(t, t.secretary)).not.toContain("site_login");
    await t.orch.sendUserMessage(t.project.id, { text: "안녕" });
    await until(() => t.runner.starts.some(s => s.memberId === t.secretary.id), "비서 시작");
    const rules = (id: string) => t.runner.starts.filter(s => s.memberId === id).at(-1)!.rules;
    expect(rules(t.lead.id)).toContain("`site_login` 을 부르고 턴을 끝낸다");
    expect(rules(t.secretary.id)).toContain("비밀번호는 바꾸는 것이 안전하다고");
    t.site.here = false;
    expect(names(t, t.pm)).not.toContain("site_login");
  });
});

describe("넣기", () => {
  test("한 번 넣고, 새 탭에서 확인하고, 탭을 닫고, 팀장을 깨운다", async () => {
    const t = await loginFixture(), card = await t.card();
    t.runner.end(t.lead.id);
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    expect(t.site.puts.map(p => [p.input.field, p.input.origin])).toEqual([["pw", ORIGIN]]);
    expect(t.site.ids).toEqual([WHO]);
    expect(t.site.live).toBe(0);
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "delivered", choice: "done", siteLogin: { state: "done", doneBy: "form" } });
    await until(() => t.runner.textsTo(t.lead.id).some(x => x.includes(`${HOST} 로그인이 끝났다`)), "팀장 깨움");
    // 팀장에게 '로그인했어요' 라는 답 글이 따로 가지 않는다.
    expect(t.store.listDeliveriesByRef("decision", card.id, t.project.id).filter(d => d.kind === "answer")).toEqual([]);
    expect(await codeOf(() => t.submit(card.id, PASSWORD))).toBe("site_login_closed");
    // 새 탭으로 이어지지 않는 사이트면 곧바로 또 묻지 않는다.
    t.site.signed = false;
    expect(JSON.stringify(await t.ask())).toContain("조금 전에 로그인했다");
  });

  test("두 번 눌러도 한 번만 넣고, 지난 차례와 확인하지 않은 처음 보는 곳은 넣지 않는다", async () => {
    const t = await loginFixture(), card = await t.card(), s = await t.logins.state(card.id), head = { attempt: s.attempt, origin: s.origin, kind: "password" as const, id: WHO };
    expect(await codeOf(() => t.logins.submit(card.id, head, bytes(PASSWORD)))).toBe("site_login_confirm_new");
    expect(t.site.puts).toHaveLength(0);
    const both = await Promise.allSettled([1, 2].map(() => t.logins.submit(card.id, { ...head, confirmNew: true }, bytes(PASSWORD))));
    expect(both.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await t.logins.idle();
    expect(t.site.puts).toHaveLength(1);
  });

  test("틀리면 다시 묻고, 두 번이면 경고하고, 세 번이면 닫는다. 새 카드와 다시 켠 서버에서도 이어 센다", async () => {
    let ahead = 0;
    const t = await loginFixture({ now: () => Date.now() + ahead }), card = await t.card();
    expect(await t.send(card.id, "틀림1")).toMatchObject({ phase: "ready", reason: "wrong", wrong: 1 });
    expect(await t.send(card.id, "틀림2")).toMatchObject({ reason: "wrong", wrong: 2, lockWarning: true });
    // 저절로 다시 넣지 않는다.
    expect(t.site.puts).toHaveLength(2);
    // 메모리의 상태가 사라져도(다시 켠 서버) 카드에 적힌 수는 남는다.
    (t.logins as unknown as { rows: Map<string, unknown> }).rows.clear();
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "ready", wrong: 2 });
    expect(await t.send(card.id, "틀림3")).toMatchObject({ phase: "ended", reason: "too_many", wrong: 3 });
    expect(await codeOf(() => t.submit(card.id, PASSWORD))).toBe("site_login_too_many");
    await t.orch.answerDecision(card.id, { choice: "skip" });
    const next = await t.card();
    expect(await t.logins.state(next.id)).toMatchObject({ phase: "ended", wrong: 3 });
    ahead = 25 * 3_600_000;
    expect(await t.logins.state(next.id)).toMatchObject({ phase: "ready", wrong: 0 });
  });

  test("인증번호, 아이디 다음에 비밀번호, 비밀번호 바꾸기 화면", async () => {
    const t = await loginFixture(), card = await t.card();
    t.site.needsCode = true;
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "code" });
    expect(t.site.live).toBe(1);
    expect(await t.send(card.id, "000000", { kind: "code", id: undefined })).toMatchObject({ phase: "code", reason: "wrong_code", wrong: 0 });
    expect(await t.send(card.id, CODE, { kind: "code", id: undefined })).toMatchObject({ phase: "done" });

    const site = new FakeSite(), two = await loginFixture({ site });
    site.login = () => site.signed ? page(DATA, { logout: true }) : signIn({ passwords: 0 });
    const c = await two.card();
    expect(c.siteLogin!.fields).toEqual({ id: true, password: false });
    expect(await two.send(c.id, "", { kind: "id" })).toMatchObject({ phase: "ready", reason: "password_next", fields: { id: false, password: true } });
    expect(await two.send(c.id, PASSWORD, { id: undefined })).toMatchObject({ phase: "done" });

    const change = await loginFixture(), d = await change.card();
    change.site.after = () => signIn({ passwords: 3 });
    expect(await change.send(d.id, PASSWORD)).toMatchObject({ phase: "unsure", reason: "change_password", wrong: 0 });
    // 확인하지 못한 것은 대표가 '네, 됐어요'를 누를 때만 끝낸다. 누가 정했는지 남긴다.
    expect(await change.logins.check(d.id, true)).toMatchObject({ phase: "done" });
    expect(change.store.requireDecision(d.id).siteLogin?.doneBy).toBe("owner_said");
  });

  test("시간이 지나면 탭을 닫고, 카드는 남아 다시 할 수 있다", async () => {
    let ahead = 0;
    const t = await loginFixture({ now: () => Date.now() + ahead }), card = await t.card();
    t.site.needsCode = true;
    await t.send(card.id, PASSWORD);
    ahead = 5 * 60_000 + 1_000;
    await t.logins.sweep();
    expect(t.site.live).toBe(0);
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "ended", reason: "expired" });
    t.site.needsCode = false;
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "done" });
  });

  test("카드를 그만두면 살아 있던 탭도 닫힌다. 다른 카드가 쓰는 중이면 넣지 않는다", async () => {
    const t = await loginFixture(), first = await t.card();
    t.site.needsCode = true;
    await t.send(first.id, PASSWORD);
    const login = t.site.login; t.site.login = () => ({ ...signIn(), origin: "https://auth.other.com", top: { origin: "https://auth.other.com", path: "/" } });
    await t.ask({ login_url: "https://auth.other.com/" });
    const second = t.cards().find(d => d.id !== first.id)!;
    expect(await codeOf(() => t.submit(second.id, PASSWORD))).toBe("site_login_other");
    t.site.login = login;
    await t.orch.answerDecision(first.id, { choice: "skip" });
    await t.logins.sweep();
    expect(t.site.live).toBe(0);
    expect(t.store.requireDecision(first.id).siteLogin?.state).toBe("closed");
  });
});

describe("주소와 다른 작업", () => {
  test("넣을 때 다른 주소가 열리면 넣지 않고, 새 주소를 보인 뒤 다시 누르게 한다", async () => {
    const t = await loginFixture(), card = await t.card();
    t.site.login = () => ({ ...signIn(), origin: "https://login.evil.com", top: { origin: "https://login.evil.com", path: "/" } });
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "ready", reason: "moved", origin: "https://login.evil.com", domain: "evil.com", newSite: true });
    expect(t.site.puts).toHaveLength(0);
    expect(t.site.ids).toEqual([]);
    expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ host: "login.evil.com", newSite: true });
    // 옛 주소를 실은 요청은 넣지 않는다.
    expect(await codeOf(() => t.submit(card.id, PASSWORD, { origin: ORIGIN }))).toBe("site_login_moved");
  });

  test("https 가 아닌 곳으로 바뀌면 넣지도, 그 주소를 카드에 적지도 않는다", async () => {
    const t = await loginFixture(), card = await t.card();
    t.site.login = () => ({ ...signIn(), origin: "http://login.example.co.kr", top: { origin: "http://login.example.co.kr", path: "/" } });
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "ready", reason: "moved", origin: ORIGIN });
    expect(t.site.puts).toHaveLength(0);
  });

  test("다른 작업이 브라우저를 쓰면 넣지 않고 어느 프로젝트인지 알린다. 비면 같은 차례로 다시 누를 수 있다", async () => {
    const t = await loginFixture(), card = await t.card(), { attempt } = await t.logins.state(card.id);
    t.site.work = { folder: t.work };
    expect(await codeOf(() => t.submit(card.id, PASSWORD))).toBe("site_login_busy");
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "ready", attempt, busy: { project: "시범 웹" } });
    expect(t.site.puts).toHaveLength(0);
    t.site.work = null;
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
  });
});

describe("화면 보며 로그인", () => {
  test("시작한 기기만 보고 누르며, 가려 넣는 글은 비밀번호 칸에만 들어간다", async () => {
    const t = await loginFixture(), card = await t.card(), { state, key } = await t.logins.view(card.id, { width: 390, height: 700 }, "폰");
    expect(state).toMatchObject({ phase: "view", viewing: true });
    expect(await t.logins.frame(card.id, key, "폰", 0)).toMatchObject({ seq: 1, origin: ORIGIN, secure: true, form: true });
    expect(await t.logins.frame(card.id, key, "폰", 1)).toBeNull();
    for (const [k, who] of [["다른번호", "폰"], [key, "다른 기기"]] as const) expect(await codeOf(() => t.logins.frame(card.id, k, who, 0))).toBe("site_login_not_viewing");
    await t.logins.input(card.id, key, "폰", { kind: "tap", x: 0.5, y: 0.5 });
    const text = (head: { origin?: string; hidden?: boolean } = {}) => t.logins.text(card.id, key, "폰", { origin: ORIGIN, hidden: true, ...head }, bytes(PASSWORD));
    expect(await codeOf(text)).toBe("site_login_focus");
    t.site.focus = { origin: ORIGIN, password: false };
    expect(await codeOf(text)).toBe("site_login_focus");
    t.site.focus = { origin: "https://evil.com", password: true };
    expect(await codeOf(text)).toBe("site_login_moved");
    t.site.focus = { origin: "http://login.example.co.kr", password: true };
    expect(await codeOf(() => text({ origin: "http://login.example.co.kr" }))).toBe("site_login_insecure");
    t.site.focus = { origin: ORIGIN, password: true };
    t.site.work = { folder: "" };
    expect(await codeOf(text)).toBe("site_login_busy");
    t.site.work = null;
    expect(t.site.puts).toHaveLength(0);
    await text();
    expect(t.site.puts[0]!.input).toMatchObject({ field: "focus", onlyPassword: true });
    // 다른 기기가 열면 앞 기기의 번호는 못 쓴다.
    const other = await t.logins.view(card.id, { width: 390, height: 700 }, "맥");
    expect(await codeOf(() => t.logins.frame(card.id, key, "폰", 0))).toBe("site_login_not_viewing");
    t.site.signed = true;
    await t.logins.check(card.id, false);
    expect(await t.settle(card.id)).toMatchObject({ phase: "done" });
    expect(t.store.requireDecision(card.id).siteLogin?.doneBy).toBe("view");
    expect(await codeOf(() => t.logins.frame(card.id, other.key, "맥", 0))).toBe("site_login_closed");
  });

  test("칸으로 안 되는 화면은 처음부터 화면 보기만 권하고 값을 받지 않는다", async () => {
    const t = await loginFixture();
    t.site.login = () => page(LOGIN);
    const card = await t.card();
    expect(card.siteLogin).toMatchObject({ viewOnly: "no_form" });
    expect(await codeOf(() => t.submit(card.id, PASSWORD))).toBe("site_login_focus");
    expect((await t.logins.view(card.id, { width: 390, height: 700 }, "폰")).state.phase).toBe("view");
    expect(await t.logins.stop(card.id)).toMatchObject({ phase: "ready" });
    expect(t.site.live).toBe(0);
    await t.logins.show(card.id);
    expect(t.site.shown).toBe(1);
  });
});

describe("옛 앱의 '로그인했어요'", () => {
  const settled = (t: Awaited<ReturnType<typeof loginFixture>>, id: string) => until(() => serverCards(t.store).get(id)?.state !== "running", "확인");
  test("되지 않았으면 다시 열고, 됐으면 끝낸다", async () => {
    const t = await loginFixture(), card = await t.card();
    for (let i = 0; i < 2; i++) {
      await t.orch.answerDecision(card.id, { choice: "done" }); await settled(t, card.id);
      expect(t.store.requireDecision(card.id)).toMatchObject({ status: "open", reopenNote: "아직 로그인되지 않았어요" });
    }
    t.site.signed = true;
    await t.orch.answerDecision(card.id, { choice: "done" }); await settled(t, card.id);
    expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ state: "done", doneBy: "mac" });
    await until(() => t.store.listPending(t.lead.id).concat().some(d => d.text.includes("로그인이 끝났다")) || t.runner.textsTo(t.lead.id).some(x => x.includes("로그인이 끝났다")), "팀장에게 알림");
  });

  test("견줄 것이 없으면 두 번째 누름을 대표의 말로 받는다(끝없이 되묻지 않는다)", async () => {
    const t = await loginFixture();
    t.site.login = () => page(LOGIN);
    const card = await t.card({ return_url: undefined });
    await t.orch.answerDecision(card.id, { choice: "done" }); await settled(t, card.id);
    expect(t.store.requireDecision(card.id).reopenNote).toContain("한 번 더 눌러");
    await t.orch.answerDecision(card.id, { choice: "done" }); await settled(t, card.id);
    expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ state: "done", doneBy: "owner_said" });
  });

  test("비서는 이 카드에 답할 수 없다", async () => {
    const t = await loginFixture(), card = await t.card();
    expect(serverCards(t.store).ownerOnly(card.id)).toBe(true);
    expect(card).not.toHaveProperty("change");
  });
});
