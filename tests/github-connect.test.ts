// 0.5.0: 앱에서 GitHub 계정 연결. gh 는 가짜(tests/github-login-fixture.ts)이고 카드·전달·HTTP·프로세스는 진짜다. 도구에서 카드가 열리는 길은 tests/github-link.test.ts.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { appKnows } from "../server/explain-compat.ts";
import { Folders } from "../server/folders.ts";
import { GitHub } from "../server/github.ts";
import { GITHUB_CONNECT_LIMITS, loginFailure, readDeviceCode } from "../server/github-connect.ts";
import { Orchestrator } from "../server/orchestrator.ts";
import type { Runner } from "../server/runner/types.ts";
import { serverCards } from "../server/server-cards.ts";
import { ApiError } from "../server/store.ts";
import { type Backend, type Decision, GITHUB_DEVICE_URL, type GithubLogin } from "../shared/types.ts";
import { ACCOUNT, CODE, githubLoginFixture, TOKEN } from "./github-login-fixture.ts";
import { ownerSays, until } from "./secretary-fixture.ts";
import { loginApi } from "./site-login-fixture.ts";

setDefaultTimeout(30_000);
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const world = (opts?: Parameters<typeof githubLoginFixture>[1]) => githubLoginFixture(closers, opts);
const http = async (t: Parameters<typeof loginApi>[0]) => { const api = await loginApi(t); closers.push(() => api.stop()); return api; };
const app = (version: string) => ({ "X-IAMCEO-App-Version": version, "X-IAMCEO-App-Platform": "ios", "X-IAMCEO-Api-Level": "1" });
const DONE = "GitHub 연결이 끝났다";
const REST = { code: null, url: null, expiresAt: null, account: null, error: null };

describe("gh 가 찍은 글 읽기", () => {
  test("코드와 주소가 모두 온 뒤에만, 정해진 자리의 것만 읽는다", () => {
    const first = `\n! First copy your one-time code: ${CODE}\n`, url = `Open this URL to continue in your web browser: ${GITHUB_DEVICE_URL}`;
    expect(readDeviceCode(first)).toBeNull();
    expect(readDeviceCode(first + url)).toBeNull(); // 주소가 아직 덜 왔을 수 있다
    expect(readDeviceCode(`${first}${url}\n`)).toEqual({ code: CODE, url: GITHUB_DEVICE_URL });
    expect(readDeviceCode(`! One-time code (${CODE}) copied to clipboard\n${url}\n`)).toEqual({ code: CODE, url: GITHUB_DEVICE_URL });
    expect(readDeviceCode(`\u001b[33m!\u001b[0m First copy your one-time code: \u001b[1m${CODE}\u001b[0m\n${url}\n`)).toEqual({ code: CODE, url: GITHUB_DEVICE_URL });
    expect(readDeviceCode(`ABCD-1234 ${url}\n`)).toBeNull();
  });
  test("실패한 까닭을 나눈다", () => {
    const of = (text: string) => { const { phase, why } = loginFailure(text); return `${phase} ${why}`; };
    expect(of("failed to authenticate via web browser: This 'device_code' has expired. (expired_token)")).toBe("expired github.login_expired");
    expect(of("failed to authenticate via web browser: This 'device_code' has been denied. (access_denied)")).toBe("failed github.login_denied");
    expect(of('Post "https://github.com/login/device/code": dial tcp: lookup github.com: no such host')).toBe("failed github.login_offline");
    // gh 가 15분을 스스로 다 세면 이렇게 끝난다(cli/oauth device/poller.go 의 ctx.Err()). 주소가 붙은 것은 요청 하나가 늦은 것이다.
    expect(of("failed to authenticate via web browser: context deadline exceeded")).toBe("expired github.login_expired");
    expect(of('failed to authenticate via web browser: Post "https://github.com/login/oauth/access_token": context deadline exceeded')).toBe("failed github.login_offline");
    expect(of("unknown flag: --skip-ssh-key")).toBe("failed github.login_old");
    expect(of("무엇인지 모를 글")).toBe("failed github.login_failed");
  });
});

describe("앱의 길", () => {
  test("시작하면 코드를 주고, 허용하면 카드가 닫히며 기다리던 직원이 모두 깬다. 띄운 것은 남지 않는다", async () => {
    const t = await world(), api = await http(t), call = async (method: string) => { const r = await api.call(method, "/api/github/login"); expect([r.status, r.headers.get("cache-control")]).toEqual([200, "no-store"]); return await r.json() as GithubLogin | null; };
    expect(await call("GET")).toBeNull();
    const card = t.card();
    expect(card).toMatchObject({ status: "open", title: "GitHub 연결이 필요해요", githubConnect: { state: "open", account: null }, options: [{ k: "done", label: "연결했어요" }, { k: "skip", label: "연결하지 않기" }] });
    expect(card.detail).toContain("GitHub 계정을 연결해 주세요. 로그인은 GitHub 화면에서 하고, 비밀번호는 IAMCEO에 보이지 않아요.");
    expect(t.said()).toEqual(["GitHub를 연결하면 하던 일을 이어서 할게요."]);
    expect(t.notices).toContain("IAMCEO · GitHub 연결");
    // 같은 연결을 또 부탁하면 카드는 그대로이고 기다리는 사람만 는다.
    for (let i = 0; i < 2; i++) expect(t.connect.ask(t.other)).toContain("이미 올라가 있다");
    expect(t.cards()).toHaveLength(1);
    expect(serverCards(t.store).get(card.id)!.target).toMatchObject({ memberId: t.lead.id, waiting: [t.other.id] });
    expect(JSON.stringify(t.store.requireDecision(card.id))).not.toContain(t.other.id);

    const first = (await call("POST"))!;
    expect(first).toEqual({ ...REST, id: first.id, phase: "starting" });
    const waiting = await t.phase("waiting");
    expect(waiting).toEqual({ ...REST, id: first.id, phase: "waiting", code: CODE, url: GITHUB_DEVICE_URL, expiresAt: waiting.expiresAt });
    const left = Date.parse(waiting.expiresAt!) - Date.now();
    expect(left > GITHUB_CONNECT_LIMITS.limitMs - 20_000 && left <= GITHUB_CONNECT_LIMITS.limitMs).toBe(true);
    // 두 번 눌러도 도는 것을 준다.
    expect([await call("POST"), await call("GET")]).toEqual([waiting, waiting]);
    expect(t.gh.logins()).toEqual(["auth login --hostname github.com --git-protocol https --web --skip-ssh-key --scopes workflow"]);
    const env = t.gh.env().split("\n");
    expect(env.filter(line => /^(GH_TOKEN|GITHUB_TOKEN|GH_DEBUG|GH_FORCE_TTY|BROWSER|IAMCEO_\w+)=/.test(line))).toEqual([]);
    expect(env).toContain("GH_BROWSER=/usr/bin/true");

    t.gh.say("allow");
    expect(await t.phase("succeeded")).toEqual({ ...REST, id: first.id, phase: "succeeded", account: ACCOUNT });
    expect(await call("GET")).toEqual({ ...REST, id: first.id, phase: "succeeded", account: ACCOUNT });
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "delivered", choice: "done", githubConnect: { state: "done", account: ACCOUNT } });
    expect(t.said().at(-1)).toBe(`@${ACCOUNT} 연결됐어요. 하던 일을 이어서 할게요.`);
    for (const { id } of [t.lead, t.other]) { await until(() => t.heard(id, DONE).length > 0, "깨움"); expect(t.heard(id, DONE)).toHaveLength(1); expect(t.heard(id, DONE)[0]).toContain(`@${ACCOUNT}`); }
    await until(() => !t.gh.left().length, "프로세스가 끝남");
    expect(t.gh.calls().filter(line => /auth (token|logout)/.test(line))).toEqual([]);
    // 끝난 지 10분이 지나면 잊는다.
    t.orch.github.host.now = () => Date.now() + GITHUB_CONNECT_LIMITS.keepMs + 1_000;
    expect(await call("GET")).toBeNull();
  });
  test("이미 로그인되어 있으면 코드를 묻지 않는다. 여러 프로젝트의 카드가 함께 끝난다", async () => {
    const t = await world(), card = t.card(), second = t.store.createProject({ name: "다른 웹", cwd: t.work, runnerEnabled: false });
    const lead = t.store.createMember({ projectId: second.id, handle: "pm", name: "총괄", kind: "conductor" }); t.connect.ask(lead);
    const elsewhere = t.store.listOpenDecisions(second.id)[0]!;
    t.gh.on("signed");
    t.connect.start();
    expect(await t.phase("succeeded")).toMatchObject({ account: ACCOUNT, code: null });
    expect(t.gh.logins()).toEqual([]);
    for (const { id } of [card, elsewhere]) expect(t.store.requireDecision(id).githubConnect).toEqual({ state: "done", account: ACCOUNT });
    expect(t.heard(lead.id, DONE)).toHaveLength(1);
  });
  test("그만두면 띄운 것이 묶음째 끝나고 카드는 그대로다. 말을 듣지 않는 gh 도 끝낸다. 다시 시작할 수 있다", async () => {
    const t = await world(), api = await http(t), card = t.card();
    for (const stubborn of [false, true]) {
      if (stubborn) t.gh.on("stubborn");
      const { id } = t.connect.start();
      await t.phase("waiting");
      expect(t.gh.left()).toHaveLength(2);
      expect(await (await api.call("DELETE", "/api/github/login")).json()).toEqual({ ...REST, id, phase: "cancelled" });
      await until(() => !t.gh.left().length, "프로세스가 끝남");
      expect(t.store.requireDecision(card.id).githubConnect).toEqual({ state: "open", account: null });
    }
    t.gh.off("stubborn");
    // 코드를 받기 전에 그만두면 gh 를 띄우지 않는다.
    const before = t.gh.logins().length;
    t.connect.start(); await t.connect.cancel(); await Bun.sleep(200);
    expect([t.gh.logins().length, t.connect.state()!.phase]).toEqual([before, "cancelled"]);
    t.connect.start(); await t.phase("waiting"); t.gh.say("allow"); await t.phase("succeeded");
    // 끝난 것은 그만둘 것이 없다.
    expect(await (await api.call("DELETE", "/api/github/login")).json()).toMatchObject({ phase: "succeeded", account: ACCOUNT });
  });
  test("시간이 지나면 expired 로 끝내고 띄운 것을 남기지 않는다. 15분이 상한이다", async () => {
    expect(GITHUB_CONNECT_LIMITS.limitMs).toBe(15 * 60_000);
    const t = await world({ timings: { limitMs: 1_500 } }), card = t.card();
    t.connect.start();
    await t.phase("waiting");
    expect(await t.phase("expired")).toMatchObject({ ...REST, error: "코드를 쓸 수 있는 시간이 지났어요. 다시 눌러 새 코드를 받아 주세요" });
    await until(() => !t.gh.left().length, "프로세스가 끝남");
    expect(t.cards().map(d => d.id)).toEqual([card.id]);
    // 다시 누르면 새 코드다.
    t.connect.start(); await t.phase("waiting"); t.gh.say("allow"); await t.phase("succeeded");
  });
  test("코드가 오지 않으면 오래 기다리지 않는다", async () => {
    const t = await world({ timings: { startMs: 400 } }); t.gh.on("mute");
    t.connect.start();
    expect((await t.phase("failed")).error).toContain("인터넷 연결을 확인");
    await until(() => !t.gh.left().length, "프로세스가 끝남");
  });
  test("실패하면 사람이 읽을 까닭을 주고, 카드는 열려 있으며, gh 의 글은 새지 않는다", async () => {
    const t = await world(), card = t.card();
    const why = async (phase: "failed" | "expired" = "failed") => { t.connect.start(); const { error, code, account } = await t.phase(phase); expect([code, account]).toEqual([null, null]); await until(() => !t.gh.left().length, "프로세스가 끝남"); return error; };
    t.gh.say("deny"); expect(await why()).toBe("GitHub에서 연결을 허용하지 않았어요. 연결하려면 다시 눌러 주세요");
    t.gh.say("expire"); expect(await why("expired")).toContain("시간이 지났어요");
    t.gh.say("timeup"); expect(await why("expired")).toContain("시간이 지났어요");
    t.gh.say("down"); expect(await why()).toContain("인터넷 연결을 확인");
    t.gh.say("broken"); expect(await why()).toBe("GitHub에 연결하지 못했어요. 다시 눌러 주세요");
    // gh 가 다른 주소를 찍으면 대표에게 보이지 않고 그만둔다.
    t.gh.say(""); t.gh.url("https://github.com.evil.test/login/device"); expect(await why()).toBe("GitHub에 연결하지 못했어요. 다시 눌러 주세요"); t.gh.off("url");
    t.gh.on("old"); expect(await why()).toContain("오래된 버전"); t.gh.off("old");
    // gh 는 됐다고 했지만 계정을 읽지 못했다. 다시 누르면 이어진다.
    t.gh.on("lost"); t.gh.say("allow"); expect(await why()).toContain("확인하지 못했어요");
    expect(t.cards().map(d => d.id)).toEqual([card.id]); expect(t.heard(t.lead.id, DONE)).toEqual([]);
    const logins = t.gh.logins().length;
    t.gh.on("signed"); t.connect.start(); await t.phase("succeeded"); expect(t.gh.logins()).toHaveLength(logins);
  });
  test("환경 값의 토큰이 맞지 않으면 까닭을 말하고 띄우지 않는다. 그 토큰이 되면 이미 연결된 것이다. gh 가 없으면 그렇게 말한다", async () => {
    const t = await world({ env: { GH_TOKEN: TOKEN } });
    t.connect.start();
    const { error } = await t.phase("failed");
    expect(error).toContain("GH_TOKEN"); expect(error).not.toContain(TOKEN); expect(t.gh.logins()).toEqual([]);
    // 앱에서 연결해도 풀리지 않으므로 카드를 올리지 않는다.
    expect(t.connect.ask(t.lead)).toBeNull(); expect(t.cards()).toEqual([]);
    t.gh.on("envok"); t.connect.start(); await t.phase("succeeded");
    t.env.PATH = "/nonexistent";
    expect(t.connect.start()).toMatchObject({ phase: "failed", error: expect.stringContaining("GitHub CLI(gh)가 없어요") });
  });
  test("GitHub 에 닿지 못해 로그인했는지 모르면 새로 로그인하지 않고, 맞는 토큰을 탓하지 않는다", async () => {
    const t = await world(); t.gh.on("signed");
    for (const how of ["offline", "limited"] as const) { t.gh.on(how); t.connect.start(); expect((await t.phase("failed")).error).toContain("GitHub에 연결하지 못했어요. Mac의 인터넷 연결을 확인"); t.gh.off(how); }
    expect(t.gh.logins()).toEqual([]);
    t.connect.start(); await t.phase("succeeded");
    const env = await world({ env: { GH_TOKEN: TOKEN } }); env.gh.on("envok"); env.gh.on("offline"); env.connect.start();
    const { error } = await env.phase("failed"); expect(error).toContain("인터넷 연결을 확인"); expect(error).not.toContain("GH_TOKEN");
  });
  test("직원의 토큰은 403 이고 아무것도 시작하지 않는다. 모르는 토큰은 401 이다", async () => {
    const t = await world(), api = await http(t), token = t.db.query<{ token: string }, [string]>("SELECT token FROM members WHERE id = ?").get(t.lead.id)!.token;
    for (const method of ["POST", "GET", "DELETE"]) {
      const r = await api.call(method, "/api/github/login", undefined, { Authorization: `Bearer ${token}` });
      expect([r.status, (await r.json() as { code: string }).code]).toEqual([403, "owner_only_card"]);
      expect((await api.call(method, "/api/github/login", undefined, { Authorization: "Bearer nope" })).status).toBe(401);
    }
    expect(t.gh.calls()).toEqual([]);
  });
  test("DB 사본으로 뜬 시험 서버는 이 Mac 의 로그인을 바꾸지 않는다", async () => {
    const t = await world(), api = await http(t); t.orch.github.host.writable = () => false;
    const r = await api.call("POST", "/api/github/login");
    expect([r.status, (await r.json() as { code: string }).code]).toEqual([409, "worktree_writes_disabled"]); expect(t.gh.calls()).toEqual([]);
  });
});

describe("카드", () => {
  test("'연결하지 않기'는 직원 모두에게 가고, 대표가 새로 말하거나 12시간이 지날 때까지 다시 묻지 않는다", async () => {
    const t = await world(), card = t.card(); t.connect.ask(t.other);
    t.connect.start(); await t.phase("waiting");
    await t.orch.answerDecision(card.id, { choice: "skip" });
    await until(() => t.heard(t.other.id, "연결하지 않고 닫혔다").length === 1, "함께 기다리던 직원");
    await until(() => t.heard(t.lead.id, "연결하지 않기").length > 0, "카드를 올린 직원");
    // 더 기다리는 카드가 없으면 도는 로그인도 끝난다.
    await t.phase("cancelled"); await until(() => !t.gh.left().length, "프로세스가 끝남");
    expect(t.store.requireDecision(card.id).githubConnect).toEqual({ state: "closed", account: null });
    expect(t.connect.ask(t.lead)).toContain("이번에는 연결하지 않겠다고 했다"); expect(t.cards()).toEqual([]);
    // 설정에서 시작한 로그인은 앞 카드의 늦은 소식으로 끊기지 않는다.
    await Bun.sleep(5); t.connect.start(); await t.phase("waiting"); t.connect.dropped(card.id); await Bun.sleep(50);
    expect(t.connect.state()!.phase).toBe("waiting"); await t.connect.cancel();
    const host = t.orch.github.host;
    host.now = () => Date.now() + 12 * 3_600_000 - 60_000; expect(t.connect.ask(t.lead)).toContain("이번에는"); expect(t.cards()).toEqual([]);
    host.now = () => Date.now() + 12 * 3_600_000 + 60_000; const again = t.card();
    host.now = () => Date.now();
    await t.orch.answerDecision(again.id, { choice: "skip" });
    expect(t.connect.ask(t.lead)).toContain("이번에는");
    await Bun.sleep(5);
    await ownerSays(t, "이제 GitHub 연결할게");
    expect(t.connect.ask(t.lead)).toContain("연결 카드를 올렸다"); expect(t.cards()).toHaveLength(1);
  });
  test("대표가 누른 일이 막힌 것이면 전에 하지 않겠다고 했어도 묻고, 직원의 상태를 바꾸지 않는다", async () => {
    const t = await world(), card = t.card();
    await t.orch.answerDecision(card.id, { choice: "skip" });
    const before = t.store.requireMember(t.other.id).status;
    expect(t.connect.ask(t.other, false)).toContain("연결 카드를 올렸다");
    expect([t.cards().length, t.store.requireMember(t.other.id).status]).toEqual([1, before]);
  });
  test("메모는 받지 않고, 직원이나 비서가 대신 답하지 못한다", async () => {
    const t = await world(), api = await http(t), card = t.card();
    for (const body of [{ choice: "done", note: "비번은 1234" }, { note: "비번은 1234" }]) expect((await (await api.call("POST", `/api/decisions/${card.id}/answer`, body)).json() as { code: string }).code).toBe("site_login_no_note");
    expect(serverCards(t.store).ownerOnly(card.id)).toBe(true);
    expect(JSON.stringify(t.db.query("SELECT * FROM decisions").all())).not.toContain("1234");
  });
  test("서버를 다시 켜면 도는 로그인은 끝나고 카드는 처음 상태다. 기다리던 직원은 잊지 않는다", async () => {
    const t = await world(), card = t.card(); t.connect.ask(t.other);
    t.connect.start(); await t.phase("waiting");
    await t.orch.shutdown();
    await until(() => !t.gh.left().length, "프로세스가 끝남");
    let refused: unknown; try { t.connect.start(); } catch (e) { refused = (e as ApiError).code; } expect(refused).toBe("server_shutting_down");
    const next = new Orchestrator({ config: t.config, store: t.store, runners: new Map<Backend, Runner>([["core", t.runner]]), secretaryAlways: true, timings: { tickMs: 60_000, retryMs: 10 }, ...t.deps }); closers.push(() => next.shutdown());
    const { connect } = next.github;
    expect(connect.state()).toBeNull();
    expect(t.store.requireDecision(card.id)).toMatchObject({ status: "open", githubConnect: { state: "open", account: null } });
    // 열린 카드가 있을 때만 한 번 묻고, 아직이면 그대로 둔다.
    const asked = t.gh.calls().length; connect.noticed(); await until(() => t.gh.calls().length > asked, "계정을 물음"); await Bun.sleep(50);
    expect(t.cards()).toHaveLength(1);
    // 확인하던 중에 꺼졌다면 이미 로그인되어 있다. 누르지 않아도 끝난다.
    t.gh.on("signed"); connect.noticed();
    await until(() => !t.cards().length, "카드가 닫힘");
    for (const { id } of [t.lead, t.other]) expect(t.heard(id, DONE)).toHaveLength(1);
    const after = t.gh.calls().length; connect.noticed(); await Bun.sleep(50); expect(t.gh.calls()).toHaveLength(after);
  });
});

describe("때가 엇갈릴 때", () => {
  /** 서버를 끈다. 전용 브라우저가 언제 닫혔는지 적는다. */
  const shut = async (t: Awaited<ReturnType<typeof world>>) => {
    const from = Date.now(), at = { browser: -1, all: -1 };
    Object.assign(t.orch, { siteBrowser: { close: async () => { at.browser = Date.now() - from; } } });
    await t.orch.shutdown(); at.all = Date.now() - from; return at;
  };
  test("GitHub 의 답이 늦어도 서버를 끄는 것을 붙잡지 않고, 전용 브라우저를 닫는다", async () => {
    const t = await world(); t.gh.slow(8); t.connect.start(); await until(() => t.gh.calls().length > 0, "계정을 물음");
    const at = await shut(t);
    expect([at.browser >= 0 && at.browser < 2_000, at.all < 3_000, t.connect.state()?.phase, t.gh.logins()]).toEqual([true, true, "cancelled", []]);
  });
  test("확인하던 중에 끄면 정한 만큼만 기다리고, 꺼진 뒤에는 카드를 건드리지 않는다", async () => {
    const t = await world({ timings: { closeMs: 300 } }), card = t.card();
    await until(() => t.gh.calls().length > 0, "카드를 올린 뒤의 확인"); t.connect.start(); await t.phase("waiting");
    t.gh.slow(2); t.gh.say("allow"); await t.phase("verifying");
    const at = await shut(t);
    expect([at.browser >= 0 && at.browser < 250, at.all < 1_500]).toEqual([true, true]);
    await Bun.sleep(2_500);
    expect([t.store.requireDecision(card.id).status, t.heard(t.lead.id, DONE)]).toEqual(["open", []]);
  });
  test("카드를 올릴 때 이미 로그인되어 있었으면 누르지 않아도 닫히고 직원이 깬다. 앞의 확인이 아직 돌고 있어도 같다", async () => {
    const t = await world(); t.gh.on("signed"); t.card();
    await until(() => !t.cards().length && t.heard(t.lead.id, DONE).length === 1, "카드가 닫힘");
    t.gh.off("signed"); t.gh.slow(0.6);
    const asked = t.gh.calls().length; t.card(); await until(() => t.gh.calls().length > asked, "계정을 물음"); await Bun.sleep(200);
    // 첫 확인은 '아직'을 받을 것이다. 그 사이 로그인했고 다른 직원이 낡은 답을 들고 온다.
    t.gh.on("signed"); t.connect.ask(t.other);
    await until(() => !t.cards().length, "카드가 닫힘");
    expect([t.heard(t.lead.id, DONE).length, t.heard(t.other.id, DONE).length]).toEqual([2, 1]);
  });
  test("옛 앱의 '연결했어요'를 확인하는 사이에 연결돼도 카드가 닫히고 모두 깬다", async () => {
    const t = await world(), card = t.card(); t.connect.ask(t.other); await until(() => t.gh.calls().length >= 1, "올린 뒤의 확인"); await Bun.sleep(300);
    t.connect.start(); await t.phase("waiting");
    t.gh.slow(1.5); const asked = t.gh.calls().length;
    await t.orch.answerDecision(card.id, { choice: "done" }); await until(() => t.gh.calls().length > asked, "계정을 물음"); await Bun.sleep(200);
    t.gh.off("slow"); t.gh.say("allow"); await t.phase("succeeded");
    await until(() => t.store.requireDecision(card.id).githubConnect?.state === "done", "카드가 닫힘");
    for (const { id } of [t.lead, t.other]) { await until(() => t.heard(id, DONE).length > 0, "깨움"); expect(t.heard(id, DONE)).toHaveLength(1); }
  });
  test("옛 앱의 답을 확인하던 중에 꺼졌다 켜지면, 이미 연결된 카드는 누르지 않아도 닫힌다", async () => {
    const t = await world(), card = t.card(); await until(() => t.gh.calls().length >= 1, "올린 뒤의 확인"); await Bun.sleep(300);
    t.store.answerDecision(card.id, { choice: "done" }); t.store.setDecisionStatus(card.id, "delivered");
    t.db.query("UPDATE server_cards SET state = 'running' WHERE decision_id = ?").run(card.id);
    t.gh.on("signed"); serverCards(t.store).recover();
    await until(() => t.store.requireDecision(card.id).githubConnect?.state === "done", "카드가 닫힘");
    expect(t.heard(t.lead.id, DONE)).toHaveLength(1);
  });
});

describe("옛 앱", () => {
  test("0.5.0 앱에만 칸을 싣고, 옛 앱에는 선택지 둘의 보통 결재로 보인다. 능력 값도 같다", async () => {
    const t = await world(), api = await http(t), card = t.card(), project = t.project.id;
    const at = async (path: string, headers: Record<string, string>) => await (await api.call("GET", path, undefined, headers)).json() as any;
    const of = (v: any): Decision => (Array.isArray(v) ? v : v.state?.decisions ?? v.decisions ?? [v]).find((d: Decision) => d.id === card.id);
    const { githubConnect, ...plain } = JSON.parse(JSON.stringify(card)); expect(githubConnect).toEqual({ state: "open", account: null });
    for (const path of [`/api/sync?projectId=${project}`, `/api/sync?projectId=${project}&lite=1`, `/api/projects/${project}/state`, `/api/projects/${project}/decisions?status=open`, `/api/decisions/${card.id}`])
      for (const [headers, knows] of [[app("0.5.0"), true], [app("dev"), true], [app("0.4.0"), false], [app("0.3.5"), false], [{}, false]] as const) expect([path, headers, of(await at(path, headers))]).toEqual([path, headers, knows ? { ...plain, githubConnect } : plain]);
    expect(plain.detail).toContain("업데이트하면 이 카드에서 바로 연결할 수 있어요");
    for (const [headers, on] of [[app("0.5.0"), true], [app("dev"), true], [app("0.4.0"), false], [{}, false]] as const) expect((await at("/api/capabilities", headers)).capabilities.githubConnect).toBe(on);
    expect(appKnows(new Headers(app("0.4.0"))).login).toBe(false);
    // 실시간도 같다.
    const listen = async (headers: Record<string, string>) => {
      const got: any[] = [], ws = new WebSocket(`${api.base.replace("http", "ws")}/ws?v=2&lite=1&window=1`, { headers: { Authorization: "Bearer code", ...headers } } as never);
      ws.onmessage = event => { got.push(JSON.parse(String(event.data))); }; closers.push(() => ws.close());
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("연결 실패")); });
      return () => got.filter(e => e.type === "decision" && e.decision.id === card.id).map(e => e.decision);
    };
    const [knows, old] = [await listen(app("0.5.0")), await listen(app("0.4.0"))];
    await t.orch.answerDecision(card.id, { choice: "skip" });
    await until(() => knows().at(-1)?.githubConnect?.state === "closed" && old().length === knows().length, "사건");
    expect(old().some(d => "githubConnect" in d)).toBe(false);
  });
  test("옛 앱의 '연결했어요'는 실제로 연결됐을 때만 끝난다. 아니면 까닭과 함께 다시 연다", async () => {
    const t = await world(), api = await http(t), card = t.card(), press = async () => { expect((await api.call("POST", `/api/decisions/${card.id}/answer`, { choice: "done" }, app("0.4.0"))).status).toBe(200); await serverCards(t.store).idle(); return t.store.requireDecision(card.id); };
    t.connect.ask(t.other);
    for (let i = 0; i < 2; i++) { const now = await press(); expect(now).toMatchObject({ status: "open", githubConnect: { state: "open" } }); expect(JSON.stringify(now)).toContain("아직 연결되지 않았어요. 앱을 업데이트하면"); }
    t.gh.on("signed");
    expect(await press()).toMatchObject({ status: "delivered", githubConnect: { state: "done", account: ACCOUNT } });
    for (const { id } of [t.lead, t.other]) expect(t.heard(id, DONE)).toHaveLength(1);
  });
});

test("연결되면 앞에 읽어 둔 저장소 목록의 '로그인해 주세요'를 버린다", async () => {
  const t = await world(), github = new GitHub(new Folders(t.gh.dir), t.env); t.connect.onConnected(() => github.forget());
  expect(await github.repos()).toEqual({ available: false, problem: "signed_out", reason: "GitHub CLI(gh)로 로그인해 주세요", repos: [] });
  t.gh.on("signed"); expect((await github.repos()).available).toBe(false);
  t.connect.start(); await t.phase("succeeded"); expect(await github.repos()).toEqual({ available: true, repos: [] });
  // 연결되기 전에 시작한 읽기가 늦게 끝나도 그 답을 들고 있지 않는다.
  t.gh.off("signed"); github.forget(); const late = github.repos(); github.forget(); t.gh.on("signed");
  expect(await github.repos()).toMatchObject({ available: true }); await late; expect(await github.repos()).toMatchObject({ available: true });
  // 연결로 풀리지 않는 까닭은 앱이 가를 수 있게 따로 준다.
  t.env.PATH = "/nonexistent"; expect(await new GitHub(new Folders(t.gh.dir), t.env).repos()).toMatchObject({ available: false, problem: "not_installed" });
});
test("코드와 토큰은 DB·파일·서버 기록·대화·직원에게 남지 않는다", async () => {
  const logs: string[] = [], spies = (["log", "warn", "error", "info", "debug"] as const).map(k => spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(x => x instanceof Error ? `${x.stack} ${x.message}` : typeof x === "string" ? x : JSON.stringify(x)).join(" ")); }));
  try {
    const t = await world(), api = await http(t), events: string[] = [];
    const ws = new WebSocket(`${api.base.replace("http", "ws")}/ws?v=2`, { headers: { Authorization: "Bearer code", ...app("0.5.0") } } as never);
    ws.onmessage = event => { events.push(String(event.data)); }; closers.push(() => ws.close());
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("연결 실패")); });
    t.card(); t.connect.ask(t.other);
    for (const said of ["broken", "deny", "allow"] as const) {
      t.gh.say(""); t.connect.start(); expect((await t.phase("waiting")).code).toBe(CODE); t.gh.say(said);
      await t.phase(said === "allow" ? "succeeded" : "failed");
    }
    await until(() => t.heard(t.other.id, DONE).length === 1, "깨움");
    const answers: string[] = [];
    for (const path of [`/api/sync?projectId=${t.project.id}`, `/api/projects/${t.project.id}/messages`, "/api/github/login"]) answers.push(await (await api.call("GET", path, undefined, app("0.5.0"))).text());
    t.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
    const all: Record<string, string> = { 기록: logs.join("\n"), 사건: events.join("\n"), 답: answers.join("\n"), 직원: t.runner.sent.map(s => s.text).join("\n") };
    for (const { name } of t.db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) try { all[`표 ${name}`] = JSON.stringify(t.db.query(`SELECT * FROM "${name}"`).all()); } catch { /* 보조 표 */ }
    const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const path = join(dir, name), s = statSync(path, { throwIfNoEntry: false }); return s?.isDirectory() ? files(path) : s?.isFile() ? [path] : []; });
    for (const path of [...files(t.home), ...files(t.work)]) all[path] = readFileSync(path, "latin1");
    // 뒤지는 눈이 실제로 보는지: 있어야 할 것은 찾는다.
    expect(all["표 server_cards"]).toContain(ACCOUNT); expect(all["기록"]).toContain("[github-login] waiting"); expect(all["사건"]).toContain("githubConnect");
    expect(Object.entries(all).filter(([, text]) => [CODE, CODE.replace("-", ""), TOKEN].some(value => text.includes(value))).map(([where]) => where)).toEqual([]);
  } finally { for (const spy of spies) spy.mockRestore(); }
});
