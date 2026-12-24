// 0.4.0: 대화창에서 사이트 로그인. 팀장이 로그인 화면에서 막히면 대표에게 카드로 묻고, 대표가 넣은 값을 이 Mac 의 Aside 에 한 번 넣고, 됐는지 확인해 팀장을 깨운다.
// 브라우저는 aside.ts, 됐는지 정하는 규칙은 judge.ts, 주소는 address.ts, 카드의 답은 cards/site-login.ts. 설계는 docs/spec.md 의 '사이트 로그인'.
//
// 지키는 것
// - 비밀 값(비밀번호·인증번호·화면 보기에서 넣는 글)은 바이트로만 받아 put 에 넘기고 바로 0 으로 덮는다. 글자로 바꾸지 않고, 상태·기록·DB·오류에 싣지 않는다.
//   아이디도 저장하지 않는다. 기록에는 결재 번호와 상태 이름만 적는다.
// - 넣는 것은 대표의 submit·text 한 번에 한 번뿐이다. 결과를 모르면 화면만 보고 정하고 다시 넣지 않는다.
// - 카드의 주소는 열린 화면에서 읽은 것이다. 넣기 바로 앞에서 다시 보고, 다르면 넣지 않고 새 주소를 보인다.
// - 상태는 메모리에만 둔다. 서버가 다시 켜지면 카드는 처음부터이고, 틀린 시각만 카드에 남아 24시간 동안 이어 센다.
// - 살아 있는 로그인은 하나다. 카드가 닫히거나 시간이 지나면 탭을 닫는다.
import { createHash, randomBytes } from "node:crypto";
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import { textRef } from "../../shared/server-text.ts";
import type { Decision, Member, SiteLoginBy, SiteLoginFields, SiteLoginFrame, SiteLoginInput, SiteLoginPhase, SiteLoginReason, SiteLoginState, SiteLoginSubmitHead, SiteLoginTextHead, SiteLoginToolArgs, SiteLoginViewStart } from "../../shared/types.ts";
import { formatSystem } from "../delivery-text.ts";
import { serverCards, type ServerCard, type ServerCardOutcome } from "../server-cards.ts";
import { ApiError, type Store } from "../store.ts";
import { cleanReason, hostOf, registrableDomain, safeOrigin, siteUrl } from "./address.ts";
import { BrowserGone, type PutResult, type Seen, type SiteBrowser, type SiteTab, type ViewShot } from "./aside.ts";
import { alreadyIn, baselineOf, judge, verdict, type Proof } from "./judge.ts";
import { viewOnlyOf, type PageLook } from "./page-code.ts";

export const SITE_LOGIN_LIMITS = { codeMs: 5 * 60_000, viewMs: 10 * 60_000, totalMs: 20 * 60_000, watchMs: 14_000, pollMs: 500, frameMs: 1_000, againMs: 10 * 60_000, wrongMs: 24 * 3_600_000, warn: 2, stop: 3, secretMax: 4_096, idMax: 254 } as const;
export type SiteLoginTimings = { -readonly [K in "watchMs" | "pollMs" | "frameMs" | "codeMs" | "viewMs" | "totalMs"]?: number };

/** 기능이 실제로 되는가. 화면 보며 로그인(view)만 따로 끌 수 있다. IAMCEO_SITE_LOGIN=0 이면 서버를 다시 띄울 때 둘 다 꺼진다. */
const READY = { card: true, view: true } as const;
export const siteLoginOff = (env: Record<string, string | undefined> = process.env): boolean => env.IAMCEO_SITE_LOGIN === "0";

type Card = ServerCard<"site_login">;
export interface SiteLoginPort {
  store: Store;
  browser: SiteBrowser;
  now?: () => number;
  timings?: SiteLoginTimings;
  /** 시험에서만: 127.0.0.1 의 가짜 화면을 받는다. */
  allowLocal?: boolean;
  /** 카드를 올렸다(팀 소식 글, 팀장의 '답 기다림', 이 Mac 의 알림). */
  asked(member: Member, decision: Decision): void;
  /** 팀장에게 시스템 글을 넣고 깨운다. */
  tell(memberId: string, text: string): void;
  /** 그 폴더에서 일하는 프로젝트의 이름. 모르면 null. */
  projectAt?(folder: string): string | null;
}

/** 카드 하나의 지금(메모리). */
interface Row { phase: SiteLoginPhase; reason?: SiteLoginReason; attempt: string; origin?: string; fields?: SiteLoginFields; busy?: { project?: string }; busyAt: number }
/** 살아 있는 브라우저 세션. */
interface Live { id: string; tab: SiteTab; until: number; hardUntil: number; by: SiteLoginBy; key?: string; viewer?: string; seq: number; shown?: string; frame?: SiteLoginFrame; shooting?: Promise<ViewShot> }

const refuse = (status: number, code: ErrorCode): ApiError => new ApiError(status, ERROR_CODES[code].ko, code);
const token = (): string => randomBytes(12).toString("base64url");
const mark = (): string => randomBytes(9).toString("hex");
const wipe = (bytes: Uint8Array): void => { bytes.fill(0); };
/** 줄바꿈이나 제어 글자, 깨진 UTF-8 은 받지 않는다. 글자로 바꾸지 않고 바이트로 본다. */
function plain(secret: Uint8Array): boolean {
  if (!secret.length || secret.length > SITE_LOGIN_LIMITS.secretMax) return false;
  for (let i = 0; i < secret.length;) {
    const b = secret[i]!, more = b < 0x80 ? 0 : b >= 0xc2 && b < 0xe0 ? 1 : b >= 0xe0 && b < 0xf0 ? 2 : b >= 0xf0 && b < 0xf5 ? 3 : -1;
    if (more < 0 || b < 0x20 || b === 0x7f || b === 0xc2 && secret[i + 1]! < 0xa0) return false;
    for (let k = 1; k <= more; k++) if ((secret[i + k]! & 0xc0) !== 0x80) return false;
    i += more + 1;
  }
  return true;
}

export class SiteLogins {
  private readonly rows = new Map<string, Row>();
  private readonly tasks = new Set<Promise<void>>();
  /** 이미 로그인된 것 같아 카드를 올리지 않은 부탁(팀장·주소마다 한 번만 그렇게 답한다). */
  private readonly skipped = new Map<string, number>();
  private live: Live | null = null;
  private opening: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private readonly now: () => number;
  private readonly limits: Required<SiteLoginTimings>;
  constructor(private readonly port: SiteLoginPort) {
    this.now = port.now ?? Date.now;
    const { watchMs, pollMs, frameMs, codeMs, viewMs, totalMs } = SITE_LOGIN_LIMITS;
    this.limits = { watchMs, pollMs, frameMs, codeMs, viewMs, totalMs, ...port.timings };
  }
  /** 도구·지침·능력 값이 모두 이것을 본다. */
  available(): boolean { return READY.card && !this.closed && this.port.browser.available(); }
  capability(): { siteLogin: boolean; siteLoginView: boolean } { const siteLogin = this.available(); return { siteLogin, siteLoginView: siteLogin && READY.view }; }

  // ---- 팀장의 부탁(도구 site_login) ----
  async ask(member: Member, args: SiteLoginToolArgs): Promise<string> {
    const { store, browser } = this.port, options = { allowLocal: this.port.allowLocal };
    if (!this.available()) throw refuse(503, "site_login_no_browser");
    const loginUrl = siteUrl(args.login_url, options)?.href, returnUrl = args.return_url === undefined ? undefined : siteUrl(args.return_url, options)?.href;
    if (!loginUrl || args.return_url !== undefined && !returnUrl) throw refuse(400, "site_login_bad_address");
    const reason = cleanReason(args.reason);
    if (!reason) throw new ApiError(400, "reason 에는 주소 말고 대표가 읽을 까닭을 한 줄로 적으세요", "site_login_bad_address");
    const before = this.same(member.projectId, card => card.target.loginUrl === loginUrl);
    if (before) return before;
    const { look, proof, bounced } = await this.first(loginUrl, returnUrl);
    if (!safeOrigin(look.origin, options) || !safeOrigin(look.top.origin, options)) throw refuse(400, "site_login_bad_address");
    const origin = look.origin, host = hostOf(origin), domain = registrableDomain(host);
    const again = this.same(member.projectId, card => card.target.origin === origin);
    if (again) return again;
    const recent = serverCards(store).list("site_login", member.projectId).find(card => card.target.origin === origin && card.state === "done" && (card.result as { by?: SiteLoginBy } | null)?.by !== "owner_said");
    if (recent && this.now() - recent.updatedAt < SITE_LOGIN_LIMITS.againMs) {
      return `${host} 은 조금 전에 로그인했다. 새 탭으로 이어지지 않는 사이트일 수 있다. 원래 주소를 새 탭에서 한 번 더 열어 보고, 그래도 로그인 화면이면 무엇이 막혔는지 todo 로 올린다. 같은 로그인을 또 부탁하지 않는다`;
    }
    const skip = `${member.id} ${origin}`, said = this.skipped.get(skip);
    if (alreadyIn(proof) && !(said && this.now() - said < SITE_LOGIN_LIMITS.againMs)) {
      this.skipped.set(skip, this.now());
      return `${host} 은 이미 로그인되어 있는 것으로 보인다. 카드를 올리지 않았다. 새 탭에서 원래 주소를 다시 열어 이어서 한다. 그래도 로그인 화면이면 이 도구를 한 번 더 부른다`;
    }
    this.skipped.delete(skip);
    const project = store.requireProject(member.projectId);
    if (project.archived || this.closed) throw refuse(409, "ask_project_archived");
    const viewOnly = viewOnlyOf(look), newSite = !this.known(member.projectId, domain);
    const params = { host, name: member.name, reason };
    const card = store.transaction(() => {
      const card = serverCards(store).ask({ kind: "site_login",
        target: { memberId: member.id, loginUrl, ...(returnUrl ? { returnUrl } : {}), origin, domain, ...(bounced && bounced !== host ? { from: bounced } : {}), reason, newSite,
          fields: { id: look.id, password: look.passwords > 0 }, ...(viewOnly ? { viewOnly } : {}), before: proof, wrongAt: [], asked: 0 },
        decision: { projectId: member.projectId, memberId: member.id, who: member.name, title: "", detail: "",
          options: [{ k: "done", label: "" }, { k: "skip", label: "" }],
          texts: { text: textRef("card.site_login", params), options: { done: { label: textRef("card.site_login.option_done") }, skip: { label: textRef("card.site_login.option_skip") } } } } });
      // 비서가 이 소식을 받아 말할 때까지 기다리지 않는다. 비서 글이 결재를 이으면 소식은 '전한 것'으로 빠지고 결재 알림도 이 글의 알림이 대신한다. 그래서 결재 뒤에 만든다.
      const secretary = store.secretaryModeOn(member.projectId) ? store.getSecretary(member.projectId) : null;
      if (secretary) store.createMessage({ projectId: member.projectId, memberId: secretary.id, who: secretary.name, kind: "알림", text: textRef(newSite ? "chat.site_login_new" : "chat.site_login", params), decisionId: card.id });
      return card;
    });
    this.port.asked(member, card);
    return `대표에게 ${host} 로그인 카드를 올렸다. 이 턴을 여기서 끝낸다. 로그인이 끝나면 [시스템] 글로 깨운다. 그동안 브라우저를 쓰지 않고, 아이디·비밀번호·인증번호를 ask·post·todo 로 묻지 않는다`;
  }
  /** 이미 묻고 있는 카드가 있으면 그 답 글. */
  private same(projectId: string, match: (card: Card) => boolean): string | null {
    const found = serverCards(this.port.store).list("site_login", projectId).find(card => match(card) && (card.state === "running" || card.state === "asked" && this.port.store.getDecision(card.decisionId)?.status === "open"));
    return found ? `${hostOf(found.target.origin)} 로그인 카드가 이미 올라가 있다. 이 턴을 여기서 끝내고 기다린다` : null;
  }
  /** 두 주소를 열어 처음 모습을 적는다. bounced 는 이어서 할 화면이 실제로 이 로그인 화면으로 넘어갔을 때 그 화면의 host. */
  private async first(loginUrl: string, returnUrl?: string): Promise<{ look: PageLook; proof: Proof; bounced?: string }> {
    let tab: SiteTab | null = null;
    try {
      tab = await this.port.browser.session();
      const look = await tab.open(loginUrl), back = returnUrl ? await tab.peek(returnUrl) : null;
      return { look, proof: { login: baselineOf(look), ...(back ? { back: baselineOf(back) } : {}) }, ...(back && back.origin === look.origin && (back.passwords || back.id) ? { bounced: hostOf(new URL(returnUrl!).origin) } : {}) };
    } catch (error) { throw this.gone(error); } finally { await tab?.close().catch(() => undefined); }
  }
  /** 전에 로그인한 적이 있거나 대표가 이 프로젝트에서 스스로 말한 도메인인가. */
  private known(projectId: string, domain: string): boolean {
    const { db } = this.port.store;
    return !!db.query("SELECT 1 FROM server_cards WHERE kind = 'site_login' AND state = 'done' AND json_extract(target_json, '$.domain') = ? LIMIT 1").get(domain)
      || !!db.query("SELECT 1 FROM messages WHERE project_id = ? AND mine = 1 AND instr(lower(body), ?) > 0 LIMIT 1").get(projectId, domain);
  }

  // ---- 상태 ----
  private card(id: string): Card {
    const card = serverCards(this.port.store).get(id);
    if (card?.kind !== "site_login") throw new ApiError(404, "결재를 찾을 수 없습니다", "decision_not_found");
    return card as Card;
  }
  /** 아직 답을 기다리는 카드. */
  private open(id: string): Card {
    const card = this.card(id);
    if (this.isOver(card)) throw refuse(409, "site_login_closed");
    if (!this.available()) throw refuse(503, "site_login_no_browser");
    return card;
  }
  private isOver(card: Card): boolean { return card.state !== "asked" || this.port.store.getDecision(card.decisionId)?.status !== "open"; }
  private row(id: string): Row {
    let row = this.rows.get(id);
    if (!row) this.rows.set(id, row = { phase: "ready", attempt: token(), busyAt: 0 });
    return row;
  }
  private set(id: string, phase: SiteLoginPhase, reason?: SiteLoginReason, more: Pick<Row, "origin" | "fields"> = {}): void {
    Object.assign(this.row(id), { phase, reason, origin: undefined, fields: undefined, ...more });
    console.log(`[site-login] ${id} ${phase}${reason ? ` ${reason}` : ""}`);
  }
  private wrongs(origin: string): number {
    const since = this.now() - SITE_LOGIN_LIMITS.wrongMs;
    return this.cardsAt(origin).reduce((sum, target) => sum + target.wrongAt.filter(at => at > since).length, 0);
  }
  private cardsAt(origin: string): (Card["target"] & { id: string })[] {
    return this.port.store.db.query<{ id: string; target: string }, [string]>("SELECT decision_id AS id, target_json AS target FROM server_cards WHERE kind = 'site_login' AND json_extract(target_json, '$.origin') = ?").all(origin)
      .map(row => ({ ...JSON.parse(row.target) as Card["target"], id: row.id }));
  }

  async state(id: string, viewer?: string): Promise<SiteLoginState> {
    const card = this.card(id), row = this.row(id);
    // 막혔다고 답한 뒤에는 비었는지 다시 본다. 비어도 저절로 넣지 않는다.
    if (row.busy && this.now() - row.busyAt > 4_000) { row.busyAt = this.now(); await this.checkBusy(row); }
    return this.view_(card, viewer);
  }
  private view_(card: Card, viewer?: string): SiteLoginState {
    const id = card.decisionId, row = this.row(id), { target } = card, over = this.isOver(card), live = this.live?.id === id ? this.live : null;
    const origin = row.origin ?? target.origin, host = hostOf(origin), wrong = this.wrongs(target.origin);
    const phase: SiteLoginPhase = !over ? row.phase : card.state === "done" ? "done" : card.state === "running" ? "checking" : "closed";
    const locked = phase === "ready" && wrong >= SITE_LOGIN_LIMITS.stop;
    return { id, phase: locked ? "ended" : phase, ...(over ? {} : locked ? { reason: "too_many" as const } : row.reason ? { reason: row.reason } : {}), attempt: row.attempt, origin, host, domain: registrableDomain(host),
      ...(target.newSite ? { newSite: true as const } : {}), fields: row.fields ?? target.fields, ...(target.viewOnly ? { viewOnly: target.viewOnly } : {}), wrong, ...(wrong >= SITE_LOGIN_LIMITS.warn ? { lockWarning: true as const } : {}),
      ...(row.busy && !over ? { busy: row.busy } : {}), ...(live && !over ? { expiresAt: new Date(Math.min(live.until, live.hardUntil)).toISOString() } : {}), ...(live?.key && !over ? { viewing: viewer === undefined || live.viewer === viewer } : {}) };
  }
  private async checkBusy(row: Row): Promise<boolean> {
    const found = await this.port.browser.busy().catch(() => null), project = found?.folder ? this.port.projectAt?.(found.folder) ?? null : null;
    row.busy = found ? project ? { project } : {} : undefined;
    row.busyAt = this.now();
    return !!found;
  }

  // ---- 카드의 칸으로 넣기 ----
  /** secret 은 어떻게 끝나든 여기서 지운다. 돌려준 뒤에도 일은 이어진다. */
  async submit(id: string, head: SiteLoginSubmitHead, secret: Uint8Array): Promise<SiteLoginState> {
    let handed = false;
    try {
      const card = this.open(id), row = this.row(id), { target } = card, was = { ...row }, code = head.kind === "code";
      if (head.attempt !== row.attempt || row.phase === "sending" || row.phase === "checking" || code !== (row.phase === "code")) throw refuse(409, "site_login_stale");
      if (head.origin !== (row.origin ?? target.origin)) throw refuse(409, "site_login_moved");
      const fields = row.fields ?? target.fields, next = row.reason === "password_next" && !!row.fields;
      if (!code) {
        if (this.wrongs(target.origin) >= SITE_LOGIN_LIMITS.stop) throw refuse(409, "site_login_too_many");
        if (target.newSite && !head.confirmNew) throw refuse(409, "site_login_confirm_new");
        if (target.viewOnly) throw refuse(409, "site_login_focus");
        if (head.kind !== (fields.password ? "password" : "id") || fields.id && !next && !head.id?.trim()) throw new ApiError(400, "요청 형식이 잘못되었습니다", "invalid_body");
      }
      if (head.kind === "id" ? secret.length > 0 : !plain(secret)) throw new ApiError(400, "요청 형식이 잘못되었습니다", "invalid_body");
      this.free(id);
      // 기다리기 전에 맡는다: 두 기기가 함께 눌러도 한 번만 넣는다.
      row.attempt = token(); row.phase = "sending"; row.reason = undefined; row.busy = undefined;
      if (await this.checkBusy(row)) {
        Object.assign(row, { attempt: was.attempt, phase: was.phase, reason: was.reason });
        throw refuse(409, "site_login_busy");
      }
      handed = true;
      this.background(id, async () => {
        try { await this.send(this.open(id), head, secret, next); } finally { wipe(secret); }
      });
      return this.view_(card);
    } finally { if (!handed) wipe(secret); }
  }
  private free(id: string): void { if (this.live && this.live.id !== id || this.opening && this.opening !== id) throw refuse(409, "site_login_other"); }

  private async send(card: Card, head: SiteLoginSubmitHead, secret: Uint8Array, next: boolean): Promise<void> {
    const id = card.decisionId, { target } = card, code = head.kind === "code";
    // 인증번호와 '비밀번호 다음' 은 살아 있는 탭에 이어 넣는다. 그 밖에는 늘 새 탭이다: 누가 미리 붙어 있을 수 없다.
    if ((code || next) && !this.live) return this.set(id, "ended", "expired");
    if (!code && !next) { await this.end(); await this.begin(id, target.loginUrl); }
    const live = this.live!, tag = mark(), first = await live.tab.look(tag);
    if (!first) return this.fail(id);
    const { look } = first;
    if (look.origin !== head.origin || !safeOrigin(look.origin, { allowLocal: this.port.allowLocal })) return this.moved(card, look);
    if (!code) {
      const blocked = viewOnlyOf(look);
      if (blocked) { await this.end(); this.retarget(card, { viewOnly: blocked }); return this.set(id, "ready"); }
      if ((look.passwords > 0) !== (head.kind === "password")) { await this.end(); this.retarget(card, { fields: { id: look.id, password: look.passwords > 0 } }); return this.set(id, "ready"); }
    } else if (!look.code) return this.judged(card, head.kind, "verify");
    live.by = "form";
    let put: PutResult = "sent";
    if (!code && look.id && head.id) put = await live.tab.fillId({ mark: tag, origin: head.origin, id: head.id.trim(), press: head.kind === "id" });
    if (put === "sent" && head.kind !== "id") {
      try { put = await live.tab.put({ field: code ? "code" : "pw", mark: tag, origin: head.origin, ...(code && look.codeBoxes ? { boxes: true } : {}) }, secret); } finally { wipe(secret); }
    }
    if (put === "moved" || put === "insecure") return this.moved(card, (await live.tab.look().catch(() => null))?.look ?? null);
    if (put !== "sent") { await live.tab.clear().catch(() => undefined); return this.fail(id); }
    this.set(id, "checking");
    await this.watch(card, head.kind, first);
  }
  private async begin(id: string, url: string): Promise<PageLook> {
    this.free(id);
    // 두 번 누른 것이 탭을 둘 열지 않게.
    if (this.opening) throw refuse(409, "site_login_stale");
    this.opening = id;
    let tab: SiteTab | null = null;
    try {
      tab = await this.port.browser.session();
      const look = await tab.open(url);
      if (this.closed) throw new BrowserGone("서버가 꺼짐");
      const at = this.now();
      this.live = { id, tab, until: at + this.limits.viewMs, hardUntil: at + this.limits.totalMs, by: "mac", seq: 0 };
      this.timer ??= setInterval(() => void this.sweep(), 5_000);
      this.timer.unref?.();
      return look;
    } catch (error) { await tab?.close().catch(() => undefined); throw error; } finally { this.opening = null; }
  }
  /** 실제로 열린 주소가 카드와 다르다. 넣지 않고 새 주소를 카드에 적는다. */
  private async moved(card: Card, look: PageLook | null): Promise<void> {
    await this.end();
    if (look && safeOrigin(look.origin, { allowLocal: this.port.allowLocal }) && look.origin !== card.target.origin) {
      const domain = registrableDomain(hostOf(look.origin)), viewOnly = viewOnlyOf(look);
      this.retarget(card, { origin: look.origin, domain, newSite: !this.known(card.projectId, domain), fields: { id: look.id, password: look.passwords > 0 }, viewOnly });
    }
    this.set(card.decisionId, "ready", "moved");
  }
  private retarget(card: Card, patch: Partial<Card["target"]>): void { serverCards(this.port.store).retarget(card, patch); }
  private async fail(id: string): Promise<void> { await this.end(); this.set(id, "ready", "failed"); }

  /** 누른 뒤의 화면을 보고 정한다. 다시 넣지 않는다. */
  private async watch(card: Card, sent: SiteLoginSubmitHead["kind"], before: Seen): Promise<void> {
    const started = this.now(), { tab } = this.live!;
    for (;;) {
      await Bun.sleep(this.limits.pollMs);
      if (this.live?.tab !== tab) throw new BrowserGone("닫힘");
      const elapsed = this.now() - started, seen = await tab.look().catch(error => { if (this.live?.tab === tab && elapsed < this.limits.watchMs) return null; throw error; });
      const found = judge(sent, before, seen, elapsed);
      if (found !== "wait") return this.judged(card, sent, found, seen?.look);
      if (elapsed >= this.limits.watchMs) return this.judged(card, sent, "verify");
    }
  }
  private async judged(card: Card, sent: SiteLoginSubmitHead["kind"], found: Exclude<ReturnType<typeof judge>, "wait">, look?: PageLook): Promise<void> {
    const id = card.decisionId, live = this.live, at = this.now();
    if (!live) return this.set(id, "ended", "expired");
    const keep = (ms: number) => { live.until = at + ms; };
    const { target } = this.card(id);
    switch (found) {
      case "wrong":
        await live.tab.clear().catch(() => undefined);
        await this.end();
        // 아이디만 넣은 것은 세지 않는다: 비밀번호를 틀린 것이 아니라 계정이 잠기지 않는다.
        if (sent !== "id") this.retarget(card, { wrongAt: [...target.wrongAt.filter(t => t > at - SITE_LOGIN_LIMITS.wrongMs), at] });
        return this.set(id, "ready", "wrong");
      case "code": keep(this.limits.codeMs); return this.set(id, "code", undefined, { origin: look!.origin });
      case "wrong_code": await live.tab.clear().catch(() => undefined); return this.set(id, "code", "wrong_code", { origin: look!.origin });
      case "password_next": keep(this.limits.codeMs); return this.set(id, "ready", "password_next", { origin: look!.origin, fields: { id: false, password: true } });
      case "unsent": await live.tab.clear().catch(() => undefined); keep(this.limits.viewMs); return this.set(id, "unsure", "unclear");
      case "change_password": case "blocked": keep(this.limits.viewMs); return this.set(id, "unsure", found);
      case "verify": {
        const result = await this.verify(card, live.tab);
        if (result === "in") return this.finish(card, live.by);
        keep(this.limits.viewMs);
        return this.set(id, "unsure", result === "out" ? "still_out" : "unclear");
      }
    }
  }
  /** 새 탭에서 다시 열어 처음과 견준다. */
  private async verify(card: Card, tab: SiteTab): Promise<ReturnType<typeof verdict>> {
    const { before, loginUrl, returnUrl } = card.target, back = returnUrl && before.back ? baselineOf(await tab.peek(returnUrl)) : undefined;
    const login = baselineOf(await tab.peek(loginUrl)), here = await tab.look().catch(() => null);
    return verdict(before, { login, ...(back ? { back } : {}) }, here?.look);
  }
  private async finish(card: Card, by: SiteLoginBy): Promise<void> {
    await this.end();
    if (!serverCards(this.port.store).complete(card.decisionId, { by })) return;
    this.set(card.decisionId, "done");
    this.done(card, by);
  }
  /** 된 뒤의 일: 틀린 수를 지우고 팀장을 깨운다. */
  private done(card: Card, by: SiteLoginBy): void {
    const { store } = this.port, { origin, memberId } = card.target, cards = serverCards(store);
    for (const { id, wrongAt } of this.cardsAt(origin)) if (wrongAt.length) cards.retarget(this.card(id), { wrongAt: [] });
    const to = store.getMember(memberId) ?? store.getConductor(card.projectId);
    if (to) this.port.tell(to.id, formatSystem(`${hostOf(origin)} 로그인이 끝났다.${by === "owner_said" ? " 서버는 확인하지 못했고 대표가 됐다고 했다. 로그인 화면이 다시 나오면 또 부탁하지 말고 무엇이 보이는지 보고한다." : ""} 새 탭에서 원래 주소를 다시 열어 하던 일을 이어서 한다. 로그인 말고 다른 일의 허락은 아니다.`));
  }

  // ---- 다 했어요 · Mac 에서 직접 ----
  async check(id: string, sure: boolean): Promise<SiteLoginState> {
    const card = this.open(id), row = this.row(id);
    if (row.phase === "sending" || row.phase === "checking") return this.view_(card);
    if (sure) {
      if (row.phase !== "unsure") throw refuse(409, "site_login_stale");
      await this.finish(card, "owner_said");
      return this.view_(this.card(id));
    }
    this.free(id);
    row.attempt = token();
    this.set(id, "checking");
    this.background(id, async () => {
      if (!this.live) await this.begin(id, card.target.loginUrl);
      await this.judged(card, "password", "verify");
    });
    return this.view_(card);
  }
  /** 옛 앱의 '로그인했어요'(cards/site-login.ts). 던지지 않는다: 확인하지 못하면 카드를 다시 연다. */
  async answered(card: Card): Promise<ServerCardOutcome<"site_login">> {
    const { target } = card;
    let found: ReturnType<typeof verdict> = "unclear", tab: SiteTab | null = null;
    if (this.live?.id === card.decisionId) await this.end();
    try { tab = await this.port.browser.session(); await tab.open(target.loginUrl); found = await this.verify(card, tab); } catch (error) { this.gone(error); } finally { await tab?.close().catch(() => undefined); }
    // 이어서 할 화면이 아직 로그인 화면으로 가면 분명히 되지 않은 것이다. 그 밖에는 두 번째 누름을 대표의 말로 받는다: 끝없이 되묻지 않는다.
    const sure = found === "out" && !!target.returnUrl;
    const by: SiteLoginBy | null = found === "in" ? "mac" : target.asked > 0 && !sure ? "owner_said" : null;
    this.rows.delete(card.decisionId);
    if (by) { this.done(card, by); return { state: "done", result: { by } }; }
    return { state: "changed", reason: textRef(sure ? "card.site_login_not_yet" : "card.site_login_unsure"), target: { ...target, asked: target.asked + 1 } };
  }
  async show(id: string): Promise<SiteLoginState> {
    const card = this.open(id), row = this.row(id);
    if (row.phase === "sending" || row.phase === "checking") throw refuse(409, "site_login_stale");
    await this.guard(id, async () => {
      if (this.live?.id !== id) await this.begin(id, card.target.loginUrl);
      const live = this.live!;
      // 대표가 그 탭을 쓰는 동안 닫지 않는다.
      live.until = live.hardUntil = this.now() + this.limits.totalMs;
      live.key = undefined;
      await live.tab.show();
      this.set(id, "ready");
    });
    return this.view_(card);
  }

  // ---- 화면 보며 로그인 ----
  async view(id: string, size: { width: number; height: number }, viewer: string): Promise<SiteLoginViewStart> {
    const card = this.open(id), row = this.row(id);
    if (row.phase === "sending" || row.phase === "checking") throw refuse(409, "site_login_stale");
    await this.guard(id, async () => {
      if (this.live?.id !== id) await this.begin(id, card.target.loginUrl);
      const live = this.live!;
      await live.tab.size(size.width, size.height);
      Object.assign(live, { key: token(), viewer, by: "view", until: this.now() + this.limits.viewMs, shown: undefined, frame: undefined });
      row.attempt = token();
      this.set(id, "view");
    });
    return { state: this.view_(card, viewer), key: this.live!.key! };
  }
  private watching(id: string, key: string, viewer: string): Live {
    this.open(id);
    const live = this.live;
    if (live?.id !== id) throw refuse(409, "site_login_gone");
    if (!live.key || live.key !== key || live.viewer !== viewer) throw refuse(403, "site_login_not_viewing");
    return live;
  }
  /** 바뀐 그림이 없으면 null. */
  async frame(id: string, key: string, viewer: string, after: number): Promise<SiteLoginFrame | null> {
    const until = Date.now() + this.limits.frameMs;
    for (;;) {
      const live = this.watching(id, key, viewer);
      if (live.frame && live.seq > after) return live.frame;
      const shot = await this.guard(id, () => live.shooting ??= live.tab.shot().finally(() => { live.shooting = undefined; }));
      this.watching(id, key, viewer);
      const { image, look, popup, dialog, focus, origin } = shot, host = hostOf(origin);
      const shown = createHash("sha1").update(image).update(JSON.stringify([origin, focus, popup, dialog])).digest("base64");
      if (shown !== live.shown) {
        live.shown = shown;
        const form = !!look && !popup && look.passwords === 1 && look.id && !viewOnlyOf(look) && !card_(this.card(id)).viewOnly;
        live.frame = { seq: ++live.seq, image, origin, host, domain: registrableDomain(host), secure: safeOrigin(origin, { allowLocal: this.port.allowLocal }), ...(focus ? { focus } : {}), ...(form ? { form: true as const } : {}), ...(popup ? { popup: true as const } : {}), ...(dialog ? { dialog: { text: dialog } } : {}) };
      }
      if (live.frame && live.seq > after) return live.frame;
      if (Date.now() >= until) return null;
      await Bun.sleep(Math.min(300, this.limits.frameMs));
    }
  }
  async input(id: string, key: string, viewer: string, input: SiteLoginInput): Promise<void> {
    const live = this.watching(id, key, viewer);
    live.until = this.now() + this.limits.viewMs;
    await this.guard(id, () => live.tab.input(input));
  }
  /** 초점이 있는 칸에 넣는다. 넣을 때마다 submit 과 같은 것을 본다. secret 은 어떻게 끝나든 지운다. */
  async text(id: string, key: string, viewer: string, head: SiteLoginTextHead, secret: Uint8Array): Promise<void> {
    try {
      const live = this.watching(id, key, viewer), row = this.row(id);
      if (!plain(secret)) throw new ApiError(400, "요청 형식이 잘못되었습니다", "invalid_body");
      if (await this.checkBusy(row)) throw refuse(409, "site_login_busy");
      const tag = mark(), focus = await this.guard(id, () => live.tab.markFocus(tag));
      if (!focus || head.hidden && !focus.password) throw refuse(409, "site_login_focus");
      if (focus.origin !== head.origin) throw refuse(409, "site_login_moved");
      if (!safeOrigin(focus.origin, { allowLocal: this.port.allowLocal })) throw refuse(409, "site_login_insecure");
      this.watching(id, key, viewer);
      live.until = this.now() + this.limits.viewMs;
      const put = await this.guard(id, () => live.tab.put({ field: "focus", mark: tag, origin: focus.origin, ...(head.hidden ? { onlyPassword: true } : {}) }, secret));
      if (put !== "sent") throw refuse(409, put === "moved" ? "site_login_moved" : put === "insecure" ? "site_login_insecure" : "site_login_focus");
    } finally { wipe(secret); }
  }

  // ---- 끝 ----
  async stop(id: string): Promise<SiteLoginState> {
    const card = this.card(id), row = this.row(id);
    // 넣는 중이면 결과를 본 뒤에 닫힌다.
    if (this.live?.id === id && row.phase !== "sending" && row.phase !== "checking") { await this.end(); row.attempt = token(); this.set(id, "ready"); }
    return this.view_(card);
  }
  private async end(): Promise<void> {
    const live = this.live;
    this.live = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await live?.tab.close().catch(() => undefined);
  }
  /** 시간이 지났거나 카드가 닫혔으면 탭을 닫는다. */
  async sweep(): Promise<void> {
    const live = this.live;
    if (!live) return;
    const row = this.row(live.id), working = row.phase === "sending" || row.phase === "checking";
    let over = true;
    try { over = this.isOver(this.card(live.id)); } catch { /* 프로젝트가 지워짐 */ }
    if (over && !working) { this.rows.delete(live.id); return this.end(); }
    if (working || this.now() < Math.min(live.until, live.hardUntil)) return;
    await this.end();
    row.attempt = token();
    this.set(live.id, "ended", "expired");
  }
  private gone(error: unknown): Error {
    if (error instanceof ApiError) return error;
    console.warn(`[site-login] 브라우저를 쓰지 못했습니다${error instanceof BrowserGone ? `: ${error.message}` : ""}`);
    return refuse(503, "site_login_no_answer");
  }
  /** 브라우저가 답하지 않으면 세션을 닫고 대표가 읽을 오류로 바꾼다. 오류의 글은 싣지 않는다(화면의 글이 섞일 수 있다). */
  private async guard<T>(id: string, work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (error) {
      if (error instanceof ApiError) throw error;
      if (this.live?.id === id) await this.end();
      this.row(id).attempt = token();
      this.set(id, "ended", "failed");
      throw this.gone(error);
    }
  }
  private background(id: string, work: () => Promise<void>): void {
    const task = work().catch(async error => {
      if (this.live?.id === id) await this.end();
      if (this.closed) return;
      this.gone(error);
      // 카드가 그 사이 닫혔으면 적을 것이 없다.
      if (error instanceof ApiError && error.code === "site_login_closed") { this.rows.delete(id); return; }
      this.set(id, "ended", "failed");
    });
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }
  /** 뒤에서 도는 일이 끝날 때까지(시험과 종료). */
  async idle(): Promise<void> { while (this.tasks.size) await Promise.all(this.tasks); }
  async close(): Promise<void> {
    this.closed = true;
    await this.end();
    await Promise.race([this.idle(), Bun.sleep(3_000)]);
  }
}
const card_ = (card: Card): Card["target"] => card.target;
