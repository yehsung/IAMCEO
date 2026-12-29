// 0.5.0: 대화창에서 GitHub 계정 연결. 이 Mac 의 gh 가 로그인되어 있지 않아 일이 막히면 대표에게 카드로 묻고, 대표가 누르면 서버가 gh 의 기기 코드 로그인을
// 화면 없이 띄워 코드를 앱에 보인다. 대표가 어느 기기에서나 GitHub 화면에 그 코드를 넣고 허용하면 gh 가 끝나고, 서버가 계정을 확인해 기다리던 직원을 깨운다.
// 카드의 규칙은 server-cards.ts, 옛 앱의 답은 cards/github-connect.ts, 경로는 routes/github.ts, 모양은 shared/v040.ts.
//
// 지키는 것
// - 토큰은 gh 만 다룬다(키체인에 두고, 못 두면 gh 의 설정 파일에 둔다). 서버는 읽지도 적지도 않고 `gh auth token` 을 부르지 않는다.
// - gh 의 출력에서는 코드와 주소만 뽑고 버린다. 코드는 메모리와 앱의 답에만 있고, 끝나면 지운다. DB·기록·알림·대화·직원에게는 싣지 않는다. 기록에는 단계 이름만 적는다.
// - 주소는 상수다(GITHUB_DEVICE_URL). gh 가 다른 주소를 찍으면 믿지 않고 그만둔다.
// - 서버가 브라우저를 열지 않는다. 표준 입력이 없으면 gh 는 주소를 찍기만 한다(cli/cli internal/authflow). 그래도 열려고 하면 아무것도 하지 않게 GH_BROWSER 를 막아 둔다.
// - 도는 로그인은 이 Mac 에 하나다(gh 의 로그인도 하나다). 카드는 프로젝트마다 하나이고, 연결되면 모든 프로젝트의 카드가 함께 끝난다.
// - 로그인은 메모리에만 있다. 서버가 다시 켜지면 카드는 처음부터이고, 기다리는 직원은 카드에 적혀 남는다.
import { randomBytes } from "node:crypto";
import { textRef, type ServerTextCode, type ServerTextRef } from "../shared/server-text.ts";
import { GITHUB_DEVICE_URL, type Decision, type GithubLogin, type GithubLoginPhase, type Member } from "../shared/types.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { githubConnectCardHandler } from "./cards/github-connect.ts";
import { stripAnsi } from "./cli-login.ts";
import { formatSystem } from "./delivery-text.ts";
import { outsideEnvironment } from "./gh-run.ts";
import { briefly } from "./orchestrator-api.ts";
import { serverCards, type ServerCard, type ServerCardOutcome } from "./server-cards.ts";
import { ApiError, type Store } from "./store.ts";
import { askedTurns } from "./turn-chain.ts";

/** startMs 는 코드를 받을 때까지, limitMs 는 모두, keepMs 는 끝난 뒤 앱이 결과를 읽을 수 있는 동안, closeMs 는 서버를 끌 때 저장된 로그인의 확인을 기다리는 동안. */
export const GITHUB_CONNECT_LIMITS = { startMs: 45_000, limitMs: 15 * 60_000, killMs: 2_000, keepMs: 10 * 60_000, retryMs: 1_500, skipMs: 12 * 3_600_000, closeMs: 5_000 } as const;
export type GithubConnectTimings = { -readonly [K in keyof typeof GITHUB_CONNECT_LIMITS]?: number };
const VERIFY_TRIES = 3, HEARD_MAX = 8 * 1024;
/** workflow: gh 는 터미널에서 묻는 로그인에서만 이 권한을 스스로 더한다. 없으면 GitHub 이 .github/workflows 를 고친 커밋을 거절한다. */
const LOGIN_ARGS = ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--skip-ssh-key", "--scopes", "workflow"];
const ACTIVE: ReadonlySet<GithubLoginPhase> = new Set(["starting", "waiting", "verifying"]);

/** `gh auth login --web` 이 표준 오류에 찍는 코드와 주소(2.96.0 의 internal/authflow/flow.go). 주소 줄까지 다 와야 준다. */
export function readDeviceCode(output: string): { code: string; url: string } | null {
  const plain = stripAnsi(output), code = /one-time code(?::\s*|\s*\()([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(plain)?.[1], url = /Open this URL[^\n]*?(https?:\/\/\S+)\s/i.exec(plain)?.[1];
  return code && url ? { code: code.toUpperCase(), url } : null;
}
/** gh 가 실패하며 남긴 글에서 대표에게 보일 까닭을 고른다. 글 자체는 보이거나 적지 않는다. */
export function loginFailure(output: string): { phase: "failed" | "expired"; why: ServerTextCode } {
  const plain = stripAnsi(output);
  if (/unknown flag/i.test(plain)) return { phase: "failed", why: "github.login_old" };
  // 뒤의 것은 gh 가 코드의 시간을 스스로 다 센 것이다(cli/oauth device/poller.go). 요청 하나가 늦은 것에는 주소가 붙는다.
  if (/expired/i.test(plain) || /context deadline exceeded/i.test(plain) && !/https?:\/\//i.test(plain)) return { phase: "expired", why: "github.login_expired" };
  if (/denied|cancell?ed/i.test(plain)) return { phase: "failed", why: "github.login_denied" };
  if (/error connecting|no such host|dial tcp|deadline exceeded|timeout|timed out|network|connection/i.test(plain)) return { phase: "failed", why: "github.login_offline" };
  return { phase: "failed", why: "github.login_failed" };
}
/** gh 가 저장된 로그인보다 먼저 쓰는 환경 값의 이름. 이 값이 있으면 로그인해도 쓰이지 않는다. */
export function tokenVariable(env: NodeJS.ProcessEnv): "GH_TOKEN" | "GITHUB_TOKEN" | null { return env.GH_TOKEN ? "GH_TOKEN" : env.GITHUB_TOKEN ? "GITHUB_TOKEN" : null; }

type Card = ServerCard<"github_connect">;
/** 지금 gh 의 계정. out 은 로그인하지 않은 것이 분명한 것이고, 둘 다 아니면 GitHub 에 닿지 못해 모른다. */
export interface GithubAccount { login: string | null; out: boolean }
export interface GithubConnectPort {
  store: Store;
  env: NodeJS.ProcessEnv;
  gh(): string | null;
  account(): Promise<GithubAccount>;
  /** 이 서버가 이 Mac 의 로그인을 바꿔도 되는가(DB 사본으로 뜬 시험 서버는 거짓). */
  writable(): boolean;
  /** 카드를 올렸다. inTurn 은 직원이 도는 턴에서 부탁한 것, 아니면 대표가 누른 일이 막힌 것이다. */
  asked(member: Member, decision: Decision, inTurn: boolean): void;
  /** 직원에게 시스템 글을 넣고 깨운다. turns 는 그 직원이 부탁한 실행들. */
  tell(memberId: string, text: string, turns: readonly string[]): void;
  now?: () => number;
  timings?: GithubConnectTimings;
}
/** heard 는 코드나 실패 까닭을 읽을 때까지만 들고 있는 gh 의 출력. */
interface Session { view: GithubLogin; startedAt: number; proc: ReturnType<typeof Bun.spawn> | null; heard: string; timer?: ReturnType<typeof setTimeout>; endedAt?: number; killing?: Promise<void>; done: Promise<void> }

export class GithubConnect {
  private session: Session | null = null;
  private closed = false;
  /** 서버가 더 기다리지 않는다. 늦게 온 답으로 DB 를 고치지 않는다. */
  private gone = false;
  private looking = false;
  private lookAgain = false;
  private readonly connected: (() => void)[] = [];
  private readonly limits: Required<GithubConnectTimings>;
  constructor(private readonly port: GithubConnectPort) {
    this.limits = { ...GITHUB_CONNECT_LIMITS, ...port.timings };
    serverCards(port.store).register(githubConnectCardHandler(this));
  }
  private now(): number { return (this.port.now ?? Date.now)(); }
  private say(ref: ServerTextRef): string { return this.port.store.renderText(ref); }
  /** 연결된 뒤 부를 것(전에 읽어 둔 '로그인하지 않음'을 버린다). */
  onConnected(heard: () => void): void { this.connected.push(heard); }

  // ---- 앱: 시작·지금·그만두기 ----
  /** 이미 도는 것이 있으면 그것을 준다. 되지 않는 까닭은 던지지 않고 failed 로 보인다. */
  start(): GithubLogin {
    if (this.closed) throw new ApiError(503, ERROR_CODES.server_shutting_down.ko, "server_shutting_down");
    if (!this.port.writable()) throw new ApiError(409, ERROR_CODES.worktree_writes_disabled.ko, "worktree_writes_disabled");
    if (this.session && ACTIVE.has(this.session.view.phase)) return { ...this.session.view };
    const session: Session = this.session = { view: { id: `gl_${randomBytes(9).toString("hex")}`, phase: "starting", code: null, url: null, expiresAt: null, account: null, error: null }, startedAt: this.now(), proc: null, heard: "", done: Promise.resolve() };
    const gh = this.port.gh();
    if (!gh) this.end(session, "failed", textRef("github.login_no_gh"));
    else session.done = this.run(session, gh).catch(error => { console.warn("[github-login] 로그인을 이어 가지 못했습니다:", (error as Error)?.name); if (!this.gone) this.end(session, "failed", textRef("github.login_failed")); return this.kill(session); });
    return { ...session.view };
  }
  state(): GithubLogin | null {
    if (this.session?.endedAt !== undefined && this.now() - this.session.endedAt > this.limits.keepMs) this.session = null;
    return this.session && { ...this.session.view };
  }
  /** gh 가 이미 로그인을 저장했으면(verifying) 그만둘 것이 없다. */
  async cancel(): Promise<GithubLogin | null> {
    const { session } = this;
    if (session && (session.view.phase === "starting" || session.view.phase === "waiting")) { this.end(session, "cancelled"); await this.kill(session); }
    return this.state();
  }
  /** 서버가 끝난다. 띄운 gh 를 남기지 않는다. 이미 저장한 로그인은 closeMs 까지만 확인을 기다린다(끝내지 못하면 다시 켜질 때 noticed 가 잇는다). */
  async close(): Promise<void> {
    this.closed = true;
    await this.cancel();
    const { session } = this;
    if (session?.view.phase === "verifying") await briefly(session.done, this.limits.closeMs, () => undefined);
    this.gone = true;
    // 그만두었거나 시간이 지난 것은 끝내는 중일 수 있다.
    if (session) await this.kill(session);
  }

  private set(session: Session, patch: Partial<GithubLogin>): void { session.view = { ...session.view, ...patch }; console.log(`[github-login] ${session.view.phase}`); }
  private end(session: Session, phase: GithubLoginPhase, why?: ServerTextRef, account: string | null = null): void {
    if (!ACTIVE.has(session.view.phase)) return;
    clearTimeout(session.timer);
    session.heard = "";
    session.endedAt = this.now();
    this.set(session, { phase, code: null, url: null, expiresAt: null, account, error: why ? this.say(why) : null });
  }
  /** 정한 시간이 지나면 끝낸다. */
  private limit(session: Session, ms: number, phase: GithubLoginPhase, why: ServerTextCode): void {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => { this.end(session, phase, textRef(why)); void this.kill(session); }, ms);
  }
  private kill(session: Session): Promise<void> {
    const { proc } = session;
    if (!proc) return Promise.resolve();
    // gh 가 띄운 것까지 묶음째 끝낸다.
    const signal = (name: "SIGTERM" | "SIGKILL") => { try { process.kill(-proc.pid, name); } catch { /* 이미 끝났다 */ } };
    return session.killing ??= (async () => {
      signal("SIGTERM");
      await Promise.race([proc.exited, Bun.sleep(this.limits.killMs)]);
      signal("SIGKILL");
      await proc.exited;
    })();
  }

  private async run(session: Session, gh: string): Promise<void> {
    const over = () => this.gone || !ACTIVE.has(session.view.phase);
    // 터미널에서 이미 로그인했거나, 앞서 연결됐지만 확인하지 못했을 수 있다. 그러면 코드를 묻지 않는다.
    const now = await this.port.account();
    if (over()) return;
    if (now.login) return this.succeed(session, now.login);
    // GitHub 에 닿지 못해 모르는 것이다. 이미 로그인되어 있을 수 있으니 새로 로그인하지 않는다: 다른 계정으로 허용하면 gh 의 계정이 바뀐다.
    if (!now.out) return this.end(session, "failed", textRef("github.login_offline"));
    // gh 는 이 값이 있으면 저장된 로그인을 쓰지 않고, 로그인도 거절한다.
    const variable = tokenVariable(this.port.env);
    if (variable) return this.end(session, "failed", textRef("github.login_env", { name: variable }));
    const env = outsideEnvironment(this.port.env);
    // GH_DEBUG 는 주고받은 것을 모두 찍고, GH_FORCE_TTY 는 물어보는 화면으로 바꾼다.
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_DEBUG", "DEBUG", "GH_FORCE_TTY", "CLICOLOR_FORCE"]) delete env[name];
    const proc = session.proc = Bun.spawn([gh, ...LOGIN_ARGS], { env: { ...env, NO_COLOR: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_BROWSER: "/usr/bin/true" }, stdin: "ignore", stdout: "ignore", stderr: "pipe", detached: true });
    const started = this.now();
    this.limit(session, this.limits.startMs, "failed", "github.login_offline");
    const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader(), read = (async () => {
      const decoder = new TextDecoder();
      try {
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          if (over() || session.view.phase === "verifying") continue;
          session.heard = (session.heard + decoder.decode(next.value, { stream: true })).slice(-HEARD_MAX);
          if (session.view.phase !== "starting") continue;
          const found = readDeviceCode(session.heard);
          if (!found) continue;
          session.heard = "";
          if (found.url !== GITHUB_DEVICE_URL) { this.end(session, "failed", textRef("github.login_failed")); void this.kill(session); continue; }
          const left = Math.max(0, started + this.limits.limitMs - this.now());
          this.limit(session, left, "expired", "github.login_expired");
          this.set(session, { phase: "waiting", code: found.code, url: GITHUB_DEVICE_URL, expiresAt: new Date(this.now() + left).toISOString() });
        }
      } catch { /* 읽기를 그만두었다 */ }
    })();
    const code = await proc.exited;
    if (code === 0 && !over()) {
      // gh 가 로그인을 저장했다. 여기서부터는 그만두기나 시간 제한이 와도 끝까지 확인한다.
      clearTimeout(session.timer);
      session.heard = "";
      this.set(session, { phase: "verifying", code: null, url: null, expiresAt: null });
    }
    // gh 가 띄운 것이 관을 쥐고 있어도 끝난 명령을 기다리지 않는다.
    await Promise.race([read, Bun.sleep(1_000)]);
    void reader.cancel().catch(() => undefined);
    await this.kill(session);
    if (over()) return;
    if (code !== 0) { const { phase, why } = loginFailure(session.heard); return this.end(session, phase, textRef(why)); }
    for (let i = 0; i < VERIFY_TRIES; i++) {
      if (i) await Bun.sleep(this.limits.retryMs);
      if (over()) return;
      const { login } = await this.port.account();
      if (over()) return;
      if (login) return this.succeed(session, login);
    }
    this.end(session, "failed", textRef("github.login_unverified"));
  }
  private succeed(session: Session, account: string): void {
    this.end(session, "succeeded", undefined, account);
    this.finish(account);
  }

  // ---- 카드 ----
  /** 연결이 필요한 일이 막혔다. 부른 쪽이 본 '로그인하지 않음'은 이미 낡았을 수 있어, 카드를 올리거나 사람을 더한 뒤 계정을 한 번 더 본다(noticed). 직원에게 줄 답 글을 돌려준다. 환경 값의 토큰이 맞지 않는 것이면 연결로 풀리지 않으므로 카드를 올리지 않고 null 이다. 대표가 누른 일이 막힌 것이면(inTurn 거짓) 전에 하지 않겠다고 했어도 다시 묻는다. */
  ask(member: Member, inTurn = true): string | null {
    const { store } = this.port, cards = serverCards(store), { projectId } = member;
    if (tokenVariable(this.port.env)) return null;
    const wait = "이 턴을 여기서 끝낸다. 연결되거나 카드가 닫히면 [시스템] 글로 깨운다. 토큰이나 비밀번호를 묻지 않고, 터미널에서 로그인해 달라고 하지 않는다";
    const open = this.open(projectId);
    if (open) {
      const { memberId, waiting = [], turns = {} } = open.target, joins = member.id !== memberId && !waiting.includes(member.id), asked = inTurn ? askedTurns(store, member.id, turns) : turns;
      if (joins || asked !== turns) cards.retarget(open, { ...(joins ? { waiting: [...waiting, member.id] } : {}), turns: asked }, true);
      this.noticed();
      return `이 Mac 이 GitHub 에 연결되어 있지 않다. 대표에게 보일 연결 카드가 이미 올라가 있다. ${wait}`;
    }
    const last = cards.list("github_connect", projectId)[0];
    if (inTurn && last && cards.declinedLately(last.decisionId, this.limits.skipMs, this.now())) return "대표가 GitHub 를 이번에는 연결하지 않겠다고 했다. 대표가 새로 말하기 전에는 카드를 올리지 않는다. GitHub 없이 되는 일을 하고, 없으면 무엇을 못 하는지 보고한다";
    if (store.requireProject(projectId).archived || this.closed) throw new ApiError(409, ERROR_CODES.ask_project_archived.ko, "ask_project_archived");
    const card = store.transaction(() => {
      const card = cards.ask({ kind: "github_connect", target: { memberId: member.id, ...(inTurn ? { turns: askedTurns(store, member.id, {}) } : {}) },
        decision: { projectId, memberId: member.id, who: member.name, title: "", detail: "", options: [{ k: "done", label: "" }, { k: "skip", label: "" }],
          texts: { text: textRef("card.github_connect"), options: { done: { label: textRef("card.github_connect.option_done") }, skip: { label: textRef("card.github_connect.option_skip") } } } } });
      // 비서 글은 결재 뒤에 만든다(site-login/sessions.ts raise 와 같은 까닭).
      this.secretary(projectId, textRef("chat.github_connect"), card.id);
      return card;
    });
    this.port.asked(member, card, inTurn);
    this.noticed();
    return `이 Mac 이 GitHub 에 연결되어 있지 않아 대표에게 연결 카드를 올렸다. ${wait}`;
  }
  private secretary(projectId: string, text: ServerTextRef, decisionId?: string): void {
    const { store } = this.port, secretary = store.secretaryModeOn(projectId) ? store.getSecretary(projectId) : null;
    if (secretary) store.createMessage({ projectId, memberId: secretary.id, who: secretary.name, kind: "알림", text, ...(decisionId ? { decisionId } : {}) });
  }
  private isOpen(card: ServerCard): boolean { return card.state === "running" || card.state === "asked" && this.port.store.getDecision(card.decisionId)?.status === "open"; }
  private open(projectId: string): Card | null { return serverCards(this.port.store).list("github_connect", projectId).find(card => this.isOpen(card)) ?? null; }
  /** 모든 프로젝트의 열린 카드. */
  private openCards(): Card[] {
    const { store } = this.port;
    return store.db.query<{ id: string }, []>("SELECT decision_id AS id FROM server_cards WHERE kind = 'github_connect' AND state = 'asked' ORDER BY created_at, rowid").all()
      .map(row => serverCards(store).get(row.id) as Card).filter(card => this.isOpen(card) && !store.getProject(card.projectId)?.archived);
  }
  /** 연결됐다. 카드를 닫는 것과 직원에게 줄 글을 함께 적는다: 사이에 서버가 꺼지면 직원이 영영 깨지 않는다. */
  private finish(account: string): void {
    for (const heard of this.connected) heard();
    for (const card of this.openCards()) {
      try { this.port.store.transaction(() => { if (serverCards(this.port.store).complete(card.decisionId, { account })) this.wakeAll(card, account); }); }
      catch (error) { console.warn(`[github-login] 연결 카드를 닫지 못했습니다: ${card.decisionId}:`, (error as Error).message); }
    }
  }
  private wakeAll(card: Card, account: string): void {
    const { store } = this.port, { memberId, waiting = [], turns = {} } = (serverCards(store).get(card.decisionId) as Card).target;
    this.secretary(card.projectId, textRef("chat.github_connected", { account }));
    const to = new Set([(store.getMember(memberId) ?? store.getConductor(card.projectId))?.id, ...waiting.filter(id => store.getMember(id))]);
    for (const id of to) if (id) this.port.tell(id, formatSystem(`GitHub 연결이 끝났다(@${account}). 하던 일을 이어서 한다. 대표가 볼 올리기·PR 카드가 이미 열려 있으면 새로 올리지 않는다. 연결은 올리기의 허락이 아니다.`), turns[id] ?? []);
  }
  /** gh 가 로그인되어 있는 것을 다른 일로 알았다(대표가 터미널에서 로그인함, 확인하던 중에 서버가 꺼짐). 열린 카드가 있으면 계정을 보고 끝낸다. */
  noticed(): void {
    if (this.closed || !this.port.writable() || this.session && ACTIVE.has(this.session.view.phase) || !this.openCards().length) return;
    // 도는 확인은 이 카드보다 먼저 물은 것이라 낡은 답을 받을 수 있다.
    if (this.looking) { this.lookAgain = true; return; }
    this.looking = true;
    void this.port.account().then(({ login }) => { if (login && !this.closed) this.finish(login); }).catch(error => console.warn("[github-login] 계정을 확인하지 못했습니다:", (error as Error).message))
      .finally(() => { this.looking = false; if (this.lookAgain) { this.lookAgain = false; this.noticed(); } });
  }
  /** 옛 앱의 '연결했어요'(cards/github-connect.ts). 그 앱에는 연결하는 화면이 없으니, 다른 길로 이미 연결됐을 때만 끝난다. */
  async answered(card: Card): Promise<ServerCardOutcome<"github_connect">> {
    const { login } = await this.port.account();
    if (!login) return this.reopened(textRef("card.github_connect_update"));
    this.wakeAll(card, login);
    // 이 카드는 답이 끝나며 닫힌다. 다른 프로젝트의 카드도 함께 끝낸다.
    this.finish(login);
    return { state: "done", result: { account: login } };
  }
  /** 카드를 다시 연다. 확인하는 동안(running)에는 연결돼도 finish 가 이 카드를 건너뛰므로, 열린 뒤에 계정을 한 번 더 본다. */
  reopened(reason: ServerTextRef): ServerCardOutcome<"github_connect"> {
    setImmediate(() => { try { this.noticed(); } catch (error) { console.warn("[github-login] 다시 연 카드를 확인하지 못했습니다:", (error as Error).message); } });
    return { state: "changed", reason };
  }
  /** 프로젝트에서 GitHub 를 껐다. 열린 카드를 거두고 올린 직원에게 알린다(함께 기다리던 직원에게는 dropped 가 알린다). */
  withdraw(projectId: string): void {
    const { store } = this.port, card = this.open(projectId);
    if (!card) return;
    store.transaction(() => {
      if (!serverCards(store).withdraw(card.decisionId, textRef("card.github_off"))) return;
      if (store.getMember(card.target.memberId)) this.port.tell(card.target.memberId, formatSystem("대표가 이 프로젝트의 GitHub 를 꺼서 연결 카드를 거두었다. GitHub 없이 되는 일을 한다."), card.target.turns?.[card.target.memberId] ?? []);
    });
  }
  /** 카드가 연결 없이 닫혔다. 카드를 올린 직원에게는 보통 결재 길로 가고, 함께 기다리던 직원에게는 여기서 알린다. 더 기다리는 카드가 없으면 도는 로그인도 그만둔다. */
  dropped(decisionId: string): void {
    const { store } = this.port, card = serverCards(store).get(decisionId) as Card | null;
    if (card?.kind !== "github_connect" || card.state === "done" || this.isOpen(card)) return;
    const { waiting = [], turns = {} } = card.target;
    if (waiting.length) store.transaction(() => {
      serverCards(store).retarget(card, { waiting: [] }, true);
      for (const id of waiting) if (store.getMember(id)) this.port.tell(id, formatSystem("기다리던 GitHub 연결 카드가 연결하지 않고 닫혔다. GitHub 없이 되는 일을 하고, 없으면 무엇을 못 하는지 보고한다."), turns[id] ?? []);
    });
    // 전에 닫힌 카드의 소식이 늦게 와도, 그 뒤에 설정에서 시작한 로그인은 두어야 한다.
    const { choice, answeredAt } = store.requireDecision(decisionId);
    if (choice === "skip" && this.session && this.session.startedAt <= Date.parse(answeredAt ?? "") && !this.openCards().length) void this.cancel();
  }
}
