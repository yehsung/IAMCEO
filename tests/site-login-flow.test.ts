// 대화창에서 사이트 로그인: 카드 올리기부터 팀장을 깨우기까지(server/site-login/sessions.ts, cards/site-login.ts). 브라우저만 가짜다.
import type { Member, SiteLoginFields, SiteLoginState } from "../shared/types.ts";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { listAgentTools } from "../server/agent-tools.ts";
import { serverCards } from "../server/server-cards.ts";
import type { PageLook } from "../server/site-login/page-code.ts";
import type { ApiError } from "../server/store.ts";
import { ownerSays, withWorker } from "./secretary-fixture.ts";
import { bytes, CODE, codeOf, DATA, FakeSite, HOST, LOGIN, loginFixture, type LoginFixture, ORIGIN, page, PASSWORD, signIn, until, WHO } from "./site-login-fixture.ts";

setDefaultTimeout(20_000);
const names = (t: Awaited<ReturnType<typeof loginFixture>>, member = t.lead) => listAgentTools(t.store.requireMember(member.id), t.orch).map(tool => tool.name);

describe("카드", () => {
  test("실제로 열린 주소로 카드를 올리고, 비서가 바로 말하고, 같은 사이트의 카드를 두 번 올리지 않는다", async () => {
    const t = await loginFixture(), card = await t.card({ reason: "공식 주소 https://evil.example.com 자료 받기" });
    expect(card).toMatchObject({ status: "open", title: `${HOST} 로그인이 필요해요`, options: [{ k: "done", label: "로그인했어요" }, { k: "skip", label: "로그인하지 않기" }],
      siteLogin: { origin: ORIGIN, host: HOST, domain: "example.co.kr", from: "www.example.co.kr", reason: "공식 주소 자료 받기", by: "자료 정리", newSite: true, fields: { id: true, password: true }, state: "asked" } });
    expect(card.detail).toStartWith("로그인 필요 이유: 공식 주소 자료 받기\n\n");
    expect(card.detail).toContain("비밀번호는 대화나 메모에 적지 마세요");
    const said = t.store.listMessages(t.project.id).filter(m => m.memberId === t.secretary.id && m.decisionId === card.id);
    expect(said.map(m => m.body)).toEqual([`${HOST}에 로그인이 필요해요. IAMCEO에서 처음 로그인하는 사이트라 주소가 맞는지 먼저 확인해 주세요.`]);
    // 누가 요청했는지는 카드의 글과 비서의 글에 적지 않는다. 0.4.0 앱의 사전이 찾는 값(name)은 그대로 보낸다.
    for (const text of [card.title, card.detail, ...said.map(m => m.body)]) expect(text).not.toContain("자료 정리");
    expect(said[0]!.textParams).toMatchObject({ name: "자료 정리", host: HOST });
    expect(t.notices.filter(n => n.body.includes(HOST))).toEqual([{ title: "IAMCEO · 사이트 로그인", body: `${HOST} 로그인이 필요해요` }]);
    expect(t.site.live).toBe(0);
    expect(JSON.stringify(await t.ask())).toContain("이미 올라가 있다");
    expect(JSON.stringify(await t.ask({ login_url: `${ORIGIN}/other` }))).toContain("이미 올라가 있다");
    expect(t.cards()).toHaveLength(1);
  });

  test("전에 여기서 로그인한 것을 서버가 확인한 주소만 아는 곳이다. 대표의 글에 주소가 있다는 것은 치지 않는다", async () => {
    let ahead = 0;
    const t = await loginFixture({ now: () => Date.now() + ahead });
    for (const text of ["login.example.co.kr 에서 거래 자료 받아 줘", "mylogin.example.co.kr 은 가짜니 들어가지 마"]) await t.orch.sendUserMessage(t.project.id, { text });
    const first = await t.card();
    expect(first.siteLogin).toMatchObject({ newSite: true });
    // 대표의 말로만 끝난 것은 확인한 것이 아니다.
    t.site.after = () => signIn({ passwords: 3 });
    await t.send(first.id, PASSWORD); await t.logins.check(first.id, true);
    ahead = 11 * 60_000;
    const second = await t.card();
    expect(second.siteLogin).toMatchObject({ newSite: true });
    t.site.after = null;
    expect((await t.send(second.id, PASSWORD)).phase).toBe("done");
    ahead = 22 * 60_000; t.site.signed = false;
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
    expect(t.logins.capability()).toEqual({ siteLogin: false, siteLoginView: false, webBrowserChoice: false });
    expect(names(t)).not.toContain("site_login");
  });

  test("부탁할 수 없는 때에는 다른 길을 알려 준다: https 가 아님, 화면이 열리지 않음", async () => {
    const t = await loginFixture();
    expect(JSON.stringify(await t.ask({ login_url: "http://printer.local/" }))).toContain("로그인 없이 되는 길을 찾고");
    t.site.offline = true;
    const said = JSON.stringify(await t.ask());
    expect(said).toContain("화면을 열지 못했습니다"); expect(said).toContain("로그인 없이 되는 길을 찾고"); expect(said).not.toContain("https로 시작하는");
    expect(t.site.live).toBe(0);
  });

  test("등록 도메인이 다르면 '이용할 사이트'를 적지 않는다(이름난 사이트의 보내 주는 링크)", async () => {
    const t = await loginFixture(), card = await t.card({ return_url: "https://www.famous.com/out?to=login" });
    expect(card.siteLogin).not.toHaveProperty("from");
  });

  test("같은 사이트를 부탁한 다른 팀장도 로그인이 끝나거나 카드가 닫히면 깨운다", async () => {
    const t = await loginFixture(), other = await withWorker(t, "지도 정리", "map"), card = await t.card();
    const heard = (id: string, what: string) => t.runner.textsTo(id).concat(t.store.listPending(id).map(d => d.text)).filter(x => x.includes(what)).length;
    for (let i = 0; i < 2; i++) expect(JSON.stringify(await t.ask({}, other))).toContain("이미 올라가 있다");
    expect(JSON.stringify(t.store.requireDecision(card.id))).not.toContain(other.id);
    await t.orch.answerDecision(card.id, { choice: "skip" });
    await until(() => heard(other.id, "로그인하지 않고 닫혔다") === 1, "기다리던 팀장에게 알림");
    // 대표가 안 하겠다고 한 곳은 대표가 새로 말할 때까지 다시 묻지 않는다.
    expect(JSON.stringify(await t.ask())).toContain("이번에는 하지 않겠다고 했다");
    expect(t.cards()).toHaveLength(0);
    await Bun.sleep(5);
    await t.orch.sendUserMessage(t.project.id, { text: "이제 로그인해도 돼" });
    const again = await t.card();
    await t.ask({}, other);
    expect((await t.send(again.id, PASSWORD)).phase).toBe("done");
    for (const id of [t.lead.id, other.id]) await until(() => heard(id, `${HOST} 로그인이 끝났다`) === 1, "둘 다 깨움");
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

describe("로그인으로 깬 턴의 보고는 로그인을 부탁한 일의 요청에 붙는다", () => {
  /** 이 글을 받은 턴이 돌 때까지. 그 앞에 끼어든 다른 턴(보고 보완, 앞 일의 소식)은 끝낸다. */
  const woken = (t: LoginFixture, to: Member, what: string) => until(() => {
    if (!t.runner.isBusy(to.id)) return false;
    if (t.runner.textsTo(to.id).at(-1)?.includes(what)) return true;
    t.runner.end(to.id);
    return false;
  }, `'${what}' 글을 받은 턴`);
  /** 대표의 요청 하나를 PM 이 이 팀장에게 맡겨 일하는 중이 되게 한다. */
  const handed = async (t: LoginFixture, to: Member, text: string) => {
    for (let i = 0; i < 10 && t.runner.isBusy(t.secretary.id); i++) { t.runner.end(t.secretary.id); await Bun.sleep(30); }
    const said = await ownerSays(t, text), { request } = await t.orch.createOwnerRequest(t.secretary, { sourceMessageIds: [said.id] });
    t.runner.end(t.secretary.id);
    await woken(t, t.pm, `#${request.id}`);
    await t.orch.assign(t.project.id, to.handle, { text, requestId: request.id }, t.store.requireMember(t.pm.id));
    t.runner.end(t.pm.id);
    await woken(t, to, text);
    return request.id;
  };
  const finish = (t: LoginFixture, who: Member, title: string) => t.orch.recordPost(t.store.requireMember(who.id), { kind: "완료", title });
  const report = (t: LoginFixture, id: string) => { const { stage, links } = t.orch.ownerRequest(t.project.id, id); return [stage, ...links.map(link => link.reportedKind)]; };

  test("카드를 올린 팀장과 함께 기다리던 팀장의 완료가 저마다 자기 요청에 붙는다", async () => {
    const t = await loginFixture(), other = await withWorker(t, "지도 정리", "map");
    const mine = await handed(t, t.lead, "거래 자료를 받아 정리해 주세요"), card = await t.card();
    t.runner.end(t.lead.id);
    const theirs = await handed(t, other, "거래처 지도를 만들어 주세요");
    await t.ask({}, other);
    // 기다리기로 한 것은 진행 글로 남기고 턴을 끝낸다.
    await t.orch.recordPost(other, { kind: "진행", title: "로그인을 기다립니다" });
    t.runner.end(other.id);
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    for (const who of [t.lead, other]) await woken(t, who, `${HOST} 로그인이 끝났다`);
    expect([report(t, mine), report(t, theirs)]).toEqual([["in_progress", null], ["in_progress", null]]);
    await finish(t, t.lead, "거래 자료를 정리했습니다");
    expect([report(t, mine), report(t, theirs)]).toEqual([["reported", "완료"], ["in_progress", null]]);
    await finish(t, other, "거래처 지도를 만들었습니다");
    expect(report(t, theirs)).toEqual(["reported", "완료"]);
  }, 30_000);

  test("기다리는 사이 다른 턴을 돌았어도 부탁한 턴의 요청에 붙고, 카드가 로그인 없이 닫혀도 함께 기다리던 팀장의 보고가 붙는다", async () => {
    const t = await loginFixture(), other = await withWorker(t, "지도 정리", "map");
    const mine = await handed(t, t.lead, "거래 자료를 받아 정리해 주세요"), first = await t.card();
    t.runner.end(t.lead.id);
    await t.orch.assign(t.project.id, t.lead.handle, { text: "오래된 메모 정리", urgent: true });
    await woken(t, t.lead, "오래된 메모");
    await finish(t, t.lead, "메모를 정리했습니다");
    expect(report(t, mine)).toEqual(["in_progress", null]);
    t.runner.end(t.lead.id);
    expect((await t.send(first.id, PASSWORD)).phase).toBe("done");
    await woken(t, t.lead, `${HOST} 로그인이 끝났다`);
    await finish(t, t.lead, "거래 자료를 정리했습니다");
    expect(report(t, mine)).toEqual(["reported", "완료"]);
    t.runner.end(t.lead.id);

    t.site.signed = false; t.logins.forget();
    const second = await t.card(), theirs = await handed(t, other, "거래처 지도를 만들어 주세요");
    await t.ask({}, other);
    await t.orch.recordPost(other, { kind: "진행", title: "로그인을 기다립니다" });
    t.runner.end(other.id);
    await t.orch.answerDecision(second.id, { choice: "skip" });
    await woken(t, other, "로그인하지 않고 닫혔다");
    await finish(t, other, "공개된 자료로 지도를 만들었습니다");
    expect(report(t, theirs)).toEqual(["reported", "완료"]);
  }, 30_000);

  test("두 요청이 같은 로그인을 기다렸으면 어느 요청의 보고인지 정하지 않고 PM 에게 묻는다", async () => {
    const t = await loginFixture(), one = await handed(t, t.lead, "거래 자료를 받아 정리해 주세요"), card = await t.card();
    t.runner.end(t.lead.id);
    const two = await handed(t, t.lead, "세금 자료도 받아 주세요");
    for (let i = 0; i < 2; i++) expect(JSON.stringify(await t.ask())).toContain("이미 올라가 있다");
    await t.orch.recordPost(t.lead, { kind: "진행", title: "로그인을 기다립니다" });
    t.runner.end(t.lead.id);
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    await woken(t, t.lead, `${HOST} 로그인이 끝났다`);
    await finish(t, t.lead, "자료를 받았습니다");
    expect([report(t, one), report(t, two)]).toEqual([["in_progress", null], ["in_progress", null]]);
    await until(() => [...t.runner.textsTo(t.pm.id), ...t.store.listPending(t.pm.id).map(d => d.text)].some(x => x.includes("자료를 받았습니다") && x.includes(one) && x.includes(two)), "PM 에게 두 요청을 적어 넘김");
  }, 30_000);
});

describe("'로그인하지 않기' 답이 늦거나 멈춘 때에도 누가 요청했는지 말하지 않는다", () => {
  /** 답을 하던 일 뒤에 40분째 세워 둔다. */
  async function waiting(code: "busy" | "input_hold") {
    const t = await loginFixture(), card = await t.card(), now = Date.now();
    await t.orch.answerDecision(card.id, { choice: "skip" });
    const d = t.store.listPending(t.lead.id).find(x => x.kind === "answer" && x.refId === card.id)!;
    t.store.db.query("UPDATE deliveries SET created_at = ? WHERE id = ?").run(new Date(now - 40 * 60_000).toISOString(), d.id);
    t.store.recordPumpVerdict(t.lead.id, { code });
    t.store.db.query("UPDATE member_delivery_verdicts SET since = ? WHERE member_id = ?").run(new Date(now - 10 * 60_000).toISOString(), t.lead.id);
    t.notices.length = 0;
    t.orch.notifyDelayedDeliveries(now);
    return { t, card, d, told: t.store.listMessages(t.project.id, { limit: 500 }).filter(m => m.who === "시스템" && m.textCode?.startsWith("chat.site_login_skip")) };
  }
  test("까닭이 있어 30분 넘게 늦으면 이름 없이 알린다. PM 에게 가는 글에는 이름과 번호가 있다", async () => {
    const { t, d, told } = await waiting("input_hold");
    expect(told.map(m => [m.kind, m.title, m.body])).toEqual([["막힘", "대표님 메시지 전달 지연", "'로그인하지 않기' 답이 30분 넘게 전달되지 않았습니다. 팀 화면에서 상태를 확인해 주세요."]]);
    expect(t.notices).toHaveLength(1);
    for (const text of [t.notices[0]!.title, t.notices[0]!.body]) expect(text).not.toContain("자료 정리");
    const copy = t.store.listPending(t.pm.id).find(x => x.kind === "system" && x.text.includes(d.id))!;
    expect(copy.text).toContain("자료 정리");
  });
  test("하던 일을 마치는 중이면 이름 없는 알림 하나이고, 전달을 멈추면 카드가 이름 없이 다시 열린다", async () => {
    const { t, card, d, told } = await waiting("busy");
    expect(told.map(m => [m.kind, m.title, m.body])).toEqual([["알림", "전달 대기", "'로그인하지 않기' 답은 지금 하는 일이 끝나면 전달됩니다."]]);
    expect(t.notices).toHaveLength(0);
    await t.orch.recoverDelivery(d.id, { operationId: crypto.randomUUID(), expectedVersion: t.store.getDeliveryRecovery(d.id)!.version, action: "stop_retry" });
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "open", reopenNote: "전달이 중단된 응답입니다. 전달되지 않았을 수 있으니 다시 결정해 주세요" });
  });
  test("요청한 팀장이 팀에서 빠지면 카드는 이름 없는 이유로 닫힌다", async () => {
    const t = await loginFixture(), card = await t.card();
    await t.orch.closeMember(t.lead.id);
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "closed", closeReason: "이 카드로는 로그인할 수 없어 닫았어요" });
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
    // 탭을 닫은 뒤에 로그인 상태를 남긴다.
    expect(t.site.kept).toEqual([0]);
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
    await Bun.sleep(5);
    await t.orch.sendUserMessage(t.project.id, { text: "다시 해 볼게" });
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
    // 확인하지 못한 것은 대표가 '로그인됐어요'를 누를 때만 끝낸다. 누가 정했는지 남긴다.
    expect(await change.logins.check(d.id, true)).toMatchObject({ phase: "done" });
    expect(change.store.requireDecision(d.id).siteLogin?.doneBy).toBe("owner_said");
  });

  test("결과를 모르는 것도 함께 센다: 칸 없는 오류 화면으로 가는 사이트, 넣은 뒤 답하지 않는 브라우저", async () => {
    const t = await loginFixture(), card = await t.card(), failed = () => page(`${ORIGIN}/error`);
    t.site.after = failed;
    // 다시 열어 보니 아직 로그인 화면이다: 칸을 다시 보인다.
    expect(await t.send(card.id, "틀림1")).toMatchObject({ phase: "ready", reason: "still_out", wrong: 1 });
    t.site.after = null; t.site.breaks = "put";
    expect(await t.send(card.id, "틀림2")).toMatchObject({ phase: "unsure", reason: "unclear", wrong: 1, lockWarning: true });
    t.site.breaks = null;
    // 다시 켠 서버도 빈 칸부터 보이지 않는다.
    (t.logins as unknown as { rows: Map<string, unknown> }).rows.clear();
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "unsure", reason: "unclear", lockWarning: true });
    expect(await t.logins.stop(card.id)).toMatchObject({ phase: "ready" });
    t.site.after = failed;
    expect(await t.send(card.id, "틀림3")).toMatchObject({ phase: "ended", reason: "too_many" });
    expect(t.site.puts).toHaveLength(3);
    // 화면 보기가 시간이 지나 닫혀도 칸이 다시 나오지 않는다.
    await t.logins.view(card.id, { width: 390, height: 700 }, "폰");
    Object.assign((t.logins as unknown as { live: { until: number } }).live, { until: 0 });
    await t.logins.sweep();
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "ended", reason: "too_many" });
    // 됐으면 모두 지운다.
    t.site.signed = true;
    await t.logins.check(card.id, false);
    expect(await t.settle(card.id)).toMatchObject({ phase: "done", wrong: 0 });
    expect(JSON.stringify(serverCards(t.store).get(card.id)!.target)).toContain('"unsureAt":[]');
  });

  test("넣지 않은 것이 분명하면 세지 않고, 번호를 물으면 비밀번호는 맞은 것이다", async () => {
    const t = await loginFixture(), card = await t.card(), tries = () => (serverCards(t.store).get(card.id)!.target as { unsureAt?: number[] }).unsureAt ?? [];
    t.site.answer = "failed";
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "ready", reason: "failed", wrong: 0 });
    expect(tries()).toEqual([]);
    t.site.answer = null; t.site.needsCode = true;
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "code" });
    expect(tries()).toEqual([]);
  });

  test("인증번호도 세 번 틀리면 칸을 거두고 화면 보기로 보낸다", async () => {
    const t = await loginFixture(), card = await t.card(), code = () => t.send(card.id, "000000", { kind: "code", id: undefined });
    t.site.needsCode = true;
    await t.send(card.id, PASSWORD);
    await code(); expect(await code()).toMatchObject({ phase: "code", reason: "wrong_code" });
    expect(await code()).toMatchObject({ phase: "unsure", reason: "code_locked", wrong: 0 });
    expect(t.site.live).toBe(1);
    expect((await t.logins.view(card.id, { width: 390, height: 700 }, "폰")).state.phase).toBe("view");
  });

  test("인증이 덜 끝난 화면, 잠긴 계정, 끊긴 인터넷을 됐다고 하지 않는다", async () => {
    const wake = (t: Awaited<ReturnType<typeof loginFixture>>) => t.runner.textsTo(t.lead.id).concat(t.store.listPending(t.lead.id).map(d => d.text)).some(x => x.includes("로그인이 끝났다"));
    for (const step of [page(`${ORIGIN}/mfa/select`), page(`${ORIGIN}/code`, { code: true }), page(`${ORIGIN}/locked`)]) {
      const t = await loginFixture(), card = await t.card();
      // 비밀번호를 넣은 뒤부터 어느 주소를 열어도 이 화면으로 보낸다.
      t.site.after = () => { t.site.login = t.site.data = () => step; return page(`${ORIGIN}/choose`); };
      expect(await t.send(card.id, PASSWORD), step.path).toMatchObject({ phase: "unsure", reason: "unclear" });
      expect(t.site.live).toBe(1);
      expect(wake(t)).toBe(false);
    }
    const t = await loginFixture(), card = await t.card();
    await t.logins.view(card.id, { width: 390, height: 700 }, "폰");
    t.site.offline = true;
    await t.logins.check(card.id, false);
    expect(await t.settle(card.id)).toMatchObject({ phase: "unsure", reason: "unclear" });
    // 보던 화면은 남는다.
    expect(t.site.live).toBe(1);
    expect(wake(t)).toBe(false);
    await t.logins.stop(card.id);
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "ended", reason: "failed", wrong: 0 });
    expect(t.site.puts).toHaveLength(0);
  });

  test("이미 로그인된 뒤에 넣으면 넣지 않고 끝낸다", async () => {
    const t = await loginFixture(), card = await t.card();
    t.site.signed = true;
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "done" });
    expect(t.site.puts).toHaveLength(0);
    expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ doneBy: "mac", host: HOST });
  });

  test("여는 사이 '로그인하지 않기'를 누르면 넣지 않는다", async () => {
    const t = await loginFixture(), card = await t.card();
    let go!: () => void; t.site.opening = new Promise<void>(done => { go = done; });
    await t.submit(card.id, PASSWORD);
    await t.orch.answerDecision(card.id, { choice: "skip" });
    go(); await t.logins.idle();
    expect(t.site.puts).toHaveLength(0); expect(t.site.ids).toEqual([]); expect(t.site.live).toBe(0);
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "closed" });
  });

  test("서버를 끄는 순간 끝나도 팀장에게 줄 글은 남는다", async () => {
    const t = await loginFixture(), card = await t.card();
    (t.orch as unknown as { closed: boolean }).closed = true;
    try { expect((await t.send(card.id, PASSWORD)).phase).toBe("done"); } finally { (t.orch as unknown as { closed: boolean }).closed = false; }
    expect(t.store.listPending(t.lead.id).some(d => d.text.includes(`${HOST} 로그인이 끝났다`))).toBe(true);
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
  test("아이디 다음이나 인증번호에서 처음 보는 주소로 넘어가면 한 번 더 묻는다. 같은 도메인이면 묻지 않는다", async () => {
    const t = await loginFixture(), card = await t.card(), code = { kind: "code" as const, id: undefined };
    t.site.after = () => page("https://otp.other.com/", { code: true });
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "code", origin: "https://otp.other.com", newSite: true });
    expect(await codeOf(() => t.submit(card.id, CODE, { ...code, confirmNew: undefined }))).toBe("site_login_confirm_new");
    expect(t.site.puts).toHaveLength(1);
    // 확인한 뒤에는 같은 주소에서 또 묻지 않는다.
    const again = await t.send(card.id, "000000", code);
    expect(again).toMatchObject({ phase: "code", reason: "wrong_code" }); expect(again).not.toHaveProperty("newSite");

    const site = new FakeSite(), two = await loginFixture({ site });
    site.login = () => signIn({ passwords: 0 });
    const c = await two.card(), next = (url: string) => { site.after = () => page(url, { passwords: 1 }); return two.send(c.id, "", { kind: "id" }); };
    expect(await next("https://pw.example.co.kr/")).not.toHaveProperty("newSite");
    await two.logins.stop(c.id);
    expect(await next("https://pw.other.com/")).toMatchObject({ reason: "password_next", newSite: true });
    expect(await codeOf(() => two.submit(c.id, PASSWORD, { id: undefined, confirmNew: undefined }))).toBe("site_login_confirm_new");
    expect(site.puts).toHaveLength(0);
  });

  test("https 가 아닌 곳으로 보내는 화면이면 칸을 그리지 않고, 넣기 직전에 알았으면 칸을 거둔다", async () => {
    const t = await loginFixture();
    t.site.login = () => signIn({ action: false });
    expect((await t.card()).siteLogin).toMatchObject({ viewOnly: "insecure" });
    const two = await loginFixture(), card = await two.card();
    two.site.login = () => signIn({ action: false });
    expect(await two.send(card.id, PASSWORD)).toMatchObject({ phase: "ready", viewOnly: "insecure" });
    expect(two.site.puts).toHaveLength(0);
    // 다시 열어 보통 화면이면 칸이 돌아온다.
    two.site.login = () => signIn();
    await two.logins.show(card.id);
    expect(await two.logins.state(card.id)).not.toHaveProperty("viewOnly");
  });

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

  test("누르자 사이트가 되물으면 틀렸다고 하지 않고 화면을 보며 답하게 한다", async () => {
    const t = await loginFixture(), card = await t.card();
    t.site.asking = true;
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "unsure", reason: "unclear" });
    expect(t.site.live).toBe(1);
    const { state } = await t.logins.view(card.id, { width: 390, height: 700 }, "폰");
    expect(state.phase).toBe("view");
    t.site.asking = false;
    await t.logins.check(card.id, false);
    expect(await t.settle(card.id)).toMatchObject({ phase: "done" });
  });
});

describe("브라우저를 받는 동안", () => {
  const told = (t: Awaited<ReturnType<typeof loginFixture>>, words: string) => t.runner.textsTo(t.lead.id).concat(t.store.listPending(t.lead.id).map(d => d.text)).filter(x => x.includes(words)).length;
  const waiting = async (ready: FakeSite["ready"] = { ready: false }) => { const site = new FakeSite(); site.ready = ready; const t = await loginFixture({ site }); return { t, site, said: JSON.stringify(await t.ask()), card: t.cards()[0]! }; };
  test("카드를 먼저 올려 받는 모습을 보이고, 값은 받지 않고, 다 받으면 열어 보고 칸을 그린다", async () => {
    const { t, site, said, card } = await waiting();
    expect(said).toContain("처음 한 번 받는 중"); expect(site.opened).toEqual([]);
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "preparing", progress: {}, origin: ORIGIN });
    site.ready = { ready: false, percent: 42 };
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "preparing", progress: { percent: 42 } });
    for (const work of [() => t.submit(card.id, PASSWORD), () => t.logins.view(card.id, { width: 390, height: 700 }, "폰"), () => t.logins.show(card.id)]) expect(await codeOf(work)).toBe("site_login_stale");
    expect(site.puts).toHaveLength(0);
    // 같은 사이트를 또 불러도 카드는 하나다.
    await t.ask(); expect(t.cards()).toHaveLength(1);
    site.login = () => site.signed ? page(DATA, { logout: true }) : signIn({ passwords: 0 });
    site.done(); await t.logins.idle();
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "ready", fields: { id: true, password: false } });
    expect(serverCards(t.store).get(card.id)!.target).not.toHaveProperty("pending");
  });
  test("0.4.0 앱(preparing 을 모른다)도 받는 동안에는 칸을 그리지 않고, 다 받으면 그린다", async () => {
    // d4232e48 의 SiteLoginStage.of: 상태가 오기 전에는 카드의 fields 로, 모르는 단계는 화면 보기만.
    const known = ["ready", "sending", "checking", "code", "view", "unsure", "ended", "done", "closed"], stage = (card: { fields: SiteLoginFields; viewOnly?: string }, state: SiteLoginState | null) => { const from = state ?? card; return state && !known.includes(state.phase) ? "page" : !from.viewOnly && (from.fields.id || from.fields.password) ? "form" : "page"; };
    const { t, site, card } = await waiting(), seen = () => t.store.requireDecision(card.id).siteLogin!;
    expect([stage(seen(), null), stage(seen(), await t.logins.state(card.id)), (await t.logins.state(card.id)).fields]).toEqual(["page", "page", { id: false, password: false }]);
    site.done(); await t.logins.idle(); expect([stage(seen(), null), stage(seen(), await t.logins.state(card.id))]).toEqual(["form", "form"]);
  });
  test("다 받고 보니 이미 로그인되어 있거나 https 가 아니면 카드를 거두고 까닭을 알린다", async () => {
    for (const [look, words] of [[() => page(DATA, { logout: true }), "이미 로그인되어 있는"], [() => page("http://login.example.co.kr/", { passwords: 1 }), "https로 시작하는"]] as const) {
      const { t, site, card } = await waiting();
      site.login = site.data = look;
      site.done(); await t.logins.idle();
      expect(t.cards()).toHaveLength(0);
      expect(told(t, words)).toBe(1);
      expect(serverCards(t.store).get(card.id)!.state).not.toBe("asked");
    }
  });
  test("받지 못하면 까닭이 카드에 보이고 팀장에게 한 번만 알리며, 되면 이어진다. '로그인하지 않기'는 그때도 된다", async () => {
    const { t, site, card } = await waiting();
    site.done("no_internet"); site.done("no_internet");
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "preparing", reason: "no_internet" });
    expect(told(t, "인터넷이 끊겼거나")).toBe(1);
    site.done(); await t.logins.idle();
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    const other = await waiting({ ready: false, problem: "no_space" });
    expect(other.said).toContain("3GB");
    await other.t.orch.answerDecision(other.card.id, { choice: "skip" });
    expect(other.t.cards()).toHaveLength(0);
    other.site.done(); await other.t.logins.idle();
    expect(other.site.opened).toEqual([]);
  });
  test("받지 못한 뒤 카드를 보는 이가 없어도 스스로 다시 해 본다", async () => {
    const site = new FakeSite(); site.ready = { ready: false }; const t = await loginFixture({ site, timings: { retryMs: 30 } }); await t.ask();
    site.done("no_internet"); const before = site.prepared;
    await until(() => site.prepared > before, "다시 해 봄");
    site.ready = { ready: true }; t.logins.boot(); await t.logins.idle();
    expect(site.opened.length).toBeGreaterThan(0);
  });
  test("서버가 다시 켜져도 열어 보지 않은 카드를 이어 연다", async () => {
    const { t, site, card } = await waiting();
    site.ready = { ready: true };
    t.logins.boot(); await t.logins.idle();
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "ready" });
  });
  test("있던 브라우저를 바꾸는 중이면 비밀번호를 받지 않고 기다리게 한다. 대표가 로그인 창을 쓰는 동안에는 새로 부탁하지 않는다", async () => {
    const t = await loginFixture(), card = await t.card();
    t.site.ready = { ready: false, updating: true };
    expect(await t.logins.state(card.id)).toMatchObject({ phase: "preparing", progress: { updating: true } });
    expect(await codeOf(() => t.submit(card.id, PASSWORD))).toBe("site_login_stale");
    t.site.ready = { ready: true };
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    t.site.windowed = true; t.site.signed = false;
    expect(JSON.stringify(await t.ask({ login_url: "https://other.example.net/login" }))).toContain("로그인 창을 쓰는 중");
  });
});

describe("오류 화면", () => {
  /** 로그인 도중의 주소: 그때만 쓰는 값이 빠지면 400 이다. */
  const HALF = `${ORIGIN}/v3/step?next=%2Fdata`, START = `${ORIGIN}/start?next=%2Fdata`;
  const broken = (status = 400, more: Partial<PageLook> = {}) => page(HALF, { status, ...more });
  const SIZE = { width: 390, height: 700 };
  /** 주소마다 다른 화면을 주는 사이트. 없는 주소는 보통 로그인 화면이다. */
  const site = (pages: Record<string, () => PageLook>) => { const site = new FakeSite(), visit = site.visit.bind(site); site.visit = url => { const usual = visit(url); return pages[url]?.() ?? usual; }; return site; };
  const told = (t: LoginFixture, words: string, id = t.lead.id) => t.runner.textsTo(id).concat(t.store.listPending(id).map(d => d.text)).filter(x => x.includes(words)).length;
  const urlOf = (t: LoginFixture, id: string) => (serverCards(t.store).get(id)!.target as { loginUrl: string }).loginUrl;

  test("로그인할 칸이 없는 4xx·5xx 면 카드를 올리지 않고 어떤 주소를 줄지 알린다. 칸이나 그림 문자가 있거나 상태를 모르면 전과 같다", async () => {
    for (const status of [400, 403, 404, 500, 503]) {
      const t = await loginFixture({ site: site({ [HALF]: () => broken(status) }) }), said = JSON.stringify(await t.ask({ login_url: HALF, return_url: undefined }));
      expect(said).toContain(`HTTP ${status}`); expect(said).toContain("로그인을 시작하는 주소"); expect(said).toContain("이어서 할 화면의 주소");
      expect([t.cards().length, t.site.live]).toEqual([0, 0]);
      // 바른 주소로 바로 다시 부탁할 수 있다.
      expect(JSON.stringify(await t.ask({ login_url: START }))).toContain("카드를 올렸다");
    }
    for (const more of [{ status: 401, passwords: 1, id: true }, { status: 403, id: true }, { status: 403, code: true }, { status: 403, captcha: true }, { status: 200 }, {}]) {
      const t = await loginFixture({ site: site({ [HALF]: () => page(HALF, more) }) });
      expect(JSON.stringify(await t.ask({ login_url: HALF, return_url: undefined }))).toContain("카드를 올렸다");
    }
  });

  test("이어서 할 화면이 같은 곳의 로그인 화면으로 넘어가면 그 주소로 시작한다. 다른 곳이나 넘어가지 않은 화면이면 하지 않는다", async () => {
    const t = await loginFixture({ site: site({ [HALF]: () => broken() }) }), card = await t.card({ login_url: HALF });
    expect(card.siteLogin).toMatchObject({ origin: ORIGIN, from: "www.example.co.kr", fields: { id: true, password: true } });
    expect(urlOf(t, card.id)).toBe(DATA);
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    for (const back of [page("https://id.other.com/login", { passwords: 1, id: true }), page(DATA, { id: true }), page(LOGIN), broken(403)]) {
      const no = await loginFixture({ site: site({ [HALF]: () => broken(), [DATA]: () => back }) });
      expect(JSON.stringify(await no.ask({ login_url: HALF }))).toContain("HTTP 400");
      expect(no.cards()).toHaveLength(0);
    }
  });

  test("받는 동안 올린 카드도 열어 보니 오류 화면이면 거두고 어떤 주소를 줄지 알린다", async () => {
    const s = site({ [HALF]: () => broken() }); s.ready = { ready: false };
    const t = await loginFixture({ site: s }); await t.ask({ login_url: HALF, return_url: undefined });
    s.done(); await t.logins.idle();
    expect(t.cards()).toHaveLength(0);
    expect(told(t, "로그인을 시작하는 주소")).toBe(1);
  });

  test("열린 카드의 주소가 오류 화면이 되었으면 같은 팀장의 새 주소로 바꾼다. 카드는 하나다", async () => {
    let gone = false;
    const t = await loginFixture({ site: site({ [HALF]: () => gone ? broken() : signIn({ keypad: true }) }) }), other = await withWorker(t, "지도 정리", "map"), card = await t.card({ login_url: HALF, return_url: undefined });
    const again = async (args: Record<string, unknown>, who = t.lead) => JSON.stringify(await t.ask({ return_url: undefined, ...args }, who));
    // 멀쩡한 카드는 바꾸지 않는다.
    expect(await again({ login_url: START })).toContain("이미 올라가 있다"); expect(urlOf(t, card.id)).toBe(HALF);
    gone = true;
    // 다른 팀장은 바꾸지 못하고 함께 기다린다.
    expect(await again({ login_url: START }, other)).toContain("이미 올라가 있다"); expect(urlOf(t, card.id)).toBe(HALF);
    const old = await t.logins.state(card.id);
    expect(await again({ login_url: START, return_url: DATA })).toContain("새 주소로 바꿨다");
    expect(t.cards().map(d => d.id)).toEqual([card.id]); expect(urlOf(t, card.id)).toBe(START);
    const now = await t.logins.state(card.id);
    expect(now).toMatchObject({ phase: "ready", origin: ORIGIN, newSite: true, fields: { id: true, password: true } }); expect(now).not.toHaveProperty("viewOnly"); expect(now.attempt).not.toBe(old.attempt);
    expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
    for (const id of [t.lead.id, other.id]) await until(() => told(t, `${HOST} 로그인이 끝났다`, id) === 1, "둘 다 깨움");
  });

  test("새 주소도 오류이거나 다른 곳으로 가면 열린 카드를 바꾸지 않는다", async () => {
    let gone = false;
    const NEXT = `${ORIGIN}/v3/next`, AWAY = `${ORIGIN}/away`;
    const t = await loginFixture({ site: site({ [HALF]: () => gone ? broken() : signIn(), [NEXT]: () => broken(404), [AWAY]: () => page("https://id.other.com/login", { passwords: 1, id: true }) }) }), card = await t.card({ login_url: HALF, return_url: undefined });
    gone = true;
    expect(JSON.stringify(await t.ask({ login_url: NEXT, return_url: undefined }))).toContain("HTTP 404");
    await t.ask({ login_url: AWAY, return_url: undefined });
    expect(urlOf(t, card.id)).toBe(HALF);
    expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ origin: ORIGIN, state: "asked" });
  });

  test("대표가 로그인하는 중이거나 결과를 모르는 카드의 주소는 바꾸지 않는다. 확인하는 사이에 시작해도 그렇다", async () => {
    let gone = false, during: (() => Promise<unknown>) | null = null, started: Promise<unknown> | undefined;
    const t = await loginFixture({ site: site({ [HALF]: () => { if (gone && during) { const work = during; during = null; gone = false; started = work(); return broken(); } return gone ? broken() : signIn(); } }) }), card = await t.card({ login_url: HALF, return_url: undefined });
    const again = async () => JSON.stringify(await t.ask({ login_url: START, return_url: undefined }));
    await t.logins.view(card.id, SIZE, "폰"); gone = true;
    expect(await again()).toContain("이미 올라가 있다");
    await t.logins.stop(card.id);
    during = () => t.logins.view(card.id, SIZE, "폰");
    expect(await again()).toContain("이미 올라가 있다"); await started;
    expect((await t.logins.state(card.id)).phase).toBe("view");
    gone = false; await t.logins.stop(card.id);
    t.site.after = () => signIn({ passwords: 3 }); expect((await t.send(card.id, PASSWORD)).phase).toBe("unsure");
    gone = true; expect(await again()).toContain("이미 올라가 있다");
    expect(urlOf(t, card.id)).toBe(HALF);
  });

  test("대표가 열었는데 오류 화면이면 까닭과 할 일을 한 줄로 알리고, 팀장에게 새 주소를 한 번 부탁한다", async () => {
    let gone = false;
    const t = await loginFixture({ site: site({ [HALF]: () => gone ? broken() : signIn() }) }), card = await t.card({ login_url: HALF, return_url: undefined });
    gone = true;
    for (const work of [() => t.logins.view(card.id, SIZE, "폰"), () => t.logins.show(card.id)]) {
      const error = await work().then(() => null, e => e as ApiError);
      expect([error?.status, error?.code]).toEqual([409, "site_login_page_error"]);
      expect(error!.message).toContain("오류 화면"); expect(error!.message).toContain("다시 열어 주세요");
      expect(t.site.live).toBe(0);
    }
    expect(t.site.shown).toBe(0);
    // 카드의 칸으로 넣으려 해도 넣지 않고 칸을 거둔다. 비밀번호는 지워지고 틀린 것으로 세지 않는다.
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "ready", viewOnly: "no_form", wrong: 0, origin: ORIGIN });
    expect(t.site.puts).toHaveLength(0);
    expect(told(t, "로그인을 시작하는 주소")).toBe(1);
    // 부탁받은 팀장이 새 주소를 주면 그대로 이어진다.
    await t.ask({ login_url: START, return_url: undefined });
    expect((await t.logins.view(card.id, SIZE, "폰")).state.phase).toBe("view");
    await t.logins.stop(card.id);
    expect(await t.logins.state(card.id)).toMatchObject({ fields: { id: true, password: true } });
  });

  test("값이 만료됐어도 이어서 할 화면이 같은 곳의 로그인 화면으로 가면 그 길로 연다", async () => {
    for (const how of ["보기", "넣기"]) {
      let gone = false;
      const t = await loginFixture({ site: site({ [HALF]: () => gone ? broken() : signIn() }) }), card = await t.card({ login_url: HALF });
      expect(urlOf(t, card.id)).toBe(HALF);
      gone = true;
      if (how === "보기") { expect((await t.logins.view(card.id, SIZE, "폰")).state.phase).toBe("view"); await t.logins.stop(card.id); }
      expect((await t.send(card.id, PASSWORD)).phase).toBe("done");
      expect(urlOf(t, card.id)).toBe(DATA);
      expect(told(t, "로그인을 시작하는 주소")).toBe(0);
    }
  });

  test("로그인 주소가 오류여도 '로그인했어요'는 이어서 할 화면으로 확인한다", async () => {
    let gone = false;
    const t = await loginFixture({ site: site({ [HALF]: () => gone ? broken() : signIn() }) }), card = await t.card({ login_url: HALF });
    gone = true; t.site.signed = true;
    await t.logins.check(card.id, false);
    expect((await t.settle(card.id)).phase).toBe("done");
  });
});

describe("사이트가 이 브라우저의 로그인을 막음", () => {
  const SIZE = { width: 390, height: 700 }, WALL = `${ORIGIN}/signin/rejected`;
  const wall = (more: Partial<PageLook> = {}) => page(WALL, { refused: true, ...more });
  const told = (t: LoginFixture, words: string, id = t.lead.id) => t.runner.textsTo(id).concat(t.store.listPending(id).map(d => d.text)).filter(x => x.includes(words)).length;
  const said = (t: LoginFixture) => t.store.listMessages(t.project.id).filter(m => m.memberId === t.secretary.id && m.textCode === "chat.site_login_refused").map(m => m.body);
  const shut = (t: LoginFixture, id: string) => {
    expect(t.store.requireDecision(id)).toMatchObject({ status: "closed", siteLogin: { state: "closed" }, closeReason: "사이트가 이 브라우저의 로그인을 받지 않아 닫았어요" });
    expect([t.site.live, t.logins.active, t.cards().length]).toEqual([0, false, 0]);
    // 대표에게는 비서가 까닭을 말하고, 다시 해 보라고 하지 않는다.
    expect(said(t)).toEqual([`${HOST}에서 IAMCEO 브라우저의 로그인을 막고 있어요. 다시 해도 로그인되지 않아 카드를 닫았고, 다른 방법이 있는지 찾아볼게요.`]);
  };

  test("화면을 보며 하다 막히면 카드를 닫고 대표와 기다리던 팀장 모두에게 까닭을 알린다", async () => {
    const t = await loginFixture(), other = await withWorker(t, "지도 정리", "map"), card = await t.card(); await t.ask({}, other);
    const { key } = await t.logins.view(card.id, SIZE, "폰");
    t.site.view = { look: wall() };
    expect(await codeOf(() => t.logins.frame(card.id, key, "폰", 0))).toBe("site_login_refused");
    shut(t, card.id);
    for (const id of [t.lead.id, other.id]) { await until(() => told(t, "공식 API", id) === 1, "알림"); expect(told(t, "로그인하지 않고 닫혔다", id)).toBe(0); }
  });

  test("카드의 칸으로 넣다 막혀도 같다. 비밀번호를 틀린 것으로 세지 않는다", async () => {
    const two = await loginFixture(); two.site.login = () => signIn({ passwords: 0 });
    const c = await two.card(); two.site.after = () => wall();
    expect((await two.send(c.id, "", { kind: "id" })).phase).toBe("closed"); shut(two, c.id);
    const t = await loginFixture(), card = await t.card(); t.site.after = () => wall();
    expect(await t.send(card.id, PASSWORD)).toMatchObject({ phase: "closed", wrong: 0 }); shut(t, card.id);
    expect(serverCards(t.store).get(card.id)!.target).toMatchObject({ unsureAt: [], wrongAt: [] });
    expect(t.site.handed.every(b => b.every(x => x === 0))).toBe(true);
  });

  test("처음 열 때나 확인할 때 막혀 있어도 닫는다", async () => {
    for (const how of ["view", "check", "submit"] as const) {
      const t = await loginFixture(), card = await t.card(); t.site.login = t.site.data = () => wall();
      if (how === "view") expect(await codeOf(() => t.logins.view(card.id, SIZE, "폰"))).toBe("site_login_refused");
      else if (how === "check") { await t.logins.check(card.id, false); await t.settle(card.id); } else await t.send(card.id, PASSWORD);
      shut(t, card.id); expect(t.site.puts).toHaveLength(0);
    }
  });

  test("막은 곳은 기억해 카드를 올리기 전에 알리고, 대표가 다시 해 보라고 하면 풀린다", async () => {
    const t = await loginFixture(), card = await t.card(), again = async (more: Record<string, unknown> = {}) => JSON.stringify(await t.ask(more));
    t.site.after = () => wall(); await t.send(card.id, PASSWORD); t.site.after = null;
    expect(await again()).toContain("받지 않는다"); expect(await again({ login_url: `${ORIGIN}/other` })).toContain("공식 API");
    // 대표가 새로 말하지 않았으면 팀장이 스스로 풀지 못한다. 다른 이야기를 한 것만으로도 풀리지 않는다.
    expect(await again({ retry: true })).toContain("받지 않는다");
    await Bun.sleep(5); await t.orch.sendUserMessage(t.project.id, { text: "로그인 다시 해 봐" });
    expect(await again()).toContain("받지 않는다"); expect(t.cards()).toHaveLength(0);
    expect(await again({ retry: true })).toContain("카드를 올렸다");
    // 이번에는 됐다: 막는다는 기억도 지워진다.
    expect((await t.send(t.cards()[0]!.id, PASSWORD)).phase).toBe("done");
    t.site.signed = false; t.logins.forget();
    expect(await again()).toContain("카드를 올렸다");
  });

  test("카드를 올리려고 열었더니 막혀 있으면 올리지 않는다. 받는 동안에도 기억한 곳이면 올리지 않는다", async () => {
    const t = await loginFixture(); t.site.login = () => wall();
    expect(JSON.stringify(await t.ask())).toContain("받지 않는다"); expect(t.cards()).toHaveLength(0);
    const u = await loginFixture(), card = await u.card(); u.site.after = () => wall(); await u.send(card.id, PASSWORD);
    u.site.ready = { ready: false }; expect(JSON.stringify(await u.ask())).toContain("받지 않는다"); expect(u.cards()).toHaveLength(0);
  });

  test("다른 사이트의 거절 화면(다른 계정으로 로그인하던 새 창)은 이 카드의 일이 아니다", async () => {
    const t = await loginFixture(), card = await t.card(), { key } = await t.logins.view(card.id, SIZE, "폰");
    t.site.view = { popup: true, look: page("https://id.other.com/signin/rejected", { refused: true }) };
    expect(await t.logins.frame(card.id, key, "폰", 0)).toMatchObject({ popup: true });
    expect(t.store.requireDecision(card.id).status).toBe("open");
  });
});

describe("화면 보며 로그인", () => {
  test("시작한 기기만 보고 누르며, 가려 넣는 글은 비밀번호 칸에만 들어간다", async () => {
    const t = await loginFixture(), card = await t.card(), { state, key } = await t.logins.view(card.id, { width: 390, height: 700 }, "폰");
    expect(state).toMatchObject({ phase: "view", viewing: true });
    expect(await t.logins.frame(card.id, key, "폰", 0)).toMatchObject({ seq: 1, origin: ORIGIN, secure: true, form: true });
    expect(await t.logins.frame(card.id, key, "폰", 1)).toBeNull();
    // 사이트가 다른 앱을 열려다 막히면 알린다.
    t.site.view = { app: true }; expect(await t.logins.frame(card.id, key, "폰", 1)).toMatchObject({ seq: 2, app: true }); t.site.view = {}; expect(await t.logins.frame(card.id, key, "폰", 2)).not.toHaveProperty("app");
    for (const [k, who] of [["다른번호", "폰"], [key, "다른 기기"]] as const) expect(await codeOf(() => t.logins.frame(card.id, k, who, 0))).toBe("site_login_not_viewing");
    await t.logins.input(card.id, key, "폰", { kind: "tap", x: 0.5, y: 0.5 });
    const text = (head: { origin?: string; hidden?: boolean; confirmNew?: true } = {}) => t.logins.text(card.id, key, "폰", { origin: ORIGIN, hidden: true, ...head }, bytes(PASSWORD));
    expect(await codeOf(text)).toBe("site_login_focus");
    t.site.focus = { origin: ORIGIN, password: false };
    expect(await codeOf(text)).toBe("site_login_focus");
    t.site.focus = { origin: "https://evil.com", password: true };
    expect(await codeOf(text)).toBe("site_login_moved");
    t.site.focus = { origin: "http://login.example.co.kr", password: true };
    expect(await codeOf(() => text({ origin: "http://login.example.co.kr" }))).toBe("site_login_insecure");
    t.site.focus = { origin: ORIGIN, password: true };
    // 카드의 칸이 아니어도 처음 보는 주소는 한 번 묻는다. 다른 사이트로 넘어가면 또 묻는다.
    expect(await codeOf(text)).toBe("site_login_confirm_new");
    expect(t.site.puts).toHaveLength(0);
    await text({ confirmNew: true });
    await text();
    t.site.focus = { origin: "https://id.other.com", password: true };
    expect(await codeOf(() => text({ origin: "https://id.other.com" }))).toBe("site_login_confirm_new");
    expect(t.site.puts).toHaveLength(2);
    expect(t.site.puts[0]!.input).toMatchObject({ field: "focus", onlyPassword: true });
    // 다시 시작한 화면의 첫 그림은 앱이 옛 번호를 실어도 간다.
    await t.logins.stop(card.id);
    const fresh = await t.logins.view(card.id, { width: 390, height: 700 }, "폰");
    for (const after of [1, 50]) expect(await t.logins.frame(card.id, fresh.key, "폰", after)).toMatchObject({ seq: 4 });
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
      expect(t.store.requireDecision(card.id)).toMatchObject({ status: "open", reopenNote: "아직 로그인되지 않았어요. 앱을 업데이트하면 이 카드에서 로그인할 수 있어요" });
    }
    t.site.signed = true;
    await t.orch.answerDecision(card.id, { choice: "done" }); await settled(t, card.id);
    expect(t.store.requireDecision(card.id).siteLogin).toMatchObject({ state: "done", doneBy: "mac" });
    await until(() => t.store.listPending(t.lead.id).concat().some(d => d.text.includes("로그인이 끝났다")) || t.runner.textsTo(t.lead.id).some(x => x.includes("로그인이 끝났다")), "팀장에게 알림");
  });

  test("견줄 것이 없어도 대표의 말로 받지 않는다: 옛 앱에는 로그인할 칸이 없다", async () => {
    const t = await loginFixture();
    t.site.login = () => page(LOGIN);
    const card = await t.card({ return_url: undefined });
    await t.orch.answerDecision(card.id, { choice: "done" }); await settled(t, card.id);
    expect(t.store.requireDecision(card.id).reopenNote).toContain("앱을 업데이트하면");
    await t.orch.answerDecision(card.id, { choice: "done" }); await settled(t, card.id);
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "open", siteLogin: { state: "asked" } });
  });

  test("비서는 이 카드에 답할 수 없다", async () => {
    const t = await loginFixture(), card = await t.card();
    expect(serverCards(t.store).ownerOnly(card.id)).toBe(true);
    expect(card).not.toHaveProperty("change");
  });
});
