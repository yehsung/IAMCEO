// 0.4.0: 대표가 누르면 서버가 실행하는 카드(반영·올리기·PR·프로그램 켜기·입력칸 지우기·사이트 로그인·GitHub 연결). 명세는 0.4.0 의 1-6.
// 새 Decision.kind 는 없다. 보통 결재에 server_cards 줄이 붙은 것이라 옛 앱에서도 그대로 답할 수 있다.
//
// 뒤 갈래가 카드 하나를 채우는 법
// 1. server/cards/<kind>.ts 에 ServerCardHandler 를 만들고, 그 기능을 조립하는 자리에서 serverCards(store).register(handler) 를 한 번 부른다.
//    등록하지 않은 kind 의 카드는 만들 수 없고, 남아 있는 카드의 답은 보통 결재처럼 물은 팀장에게 간다.
// 2. 카드는 serverCards(store).ask({ kind, target, change?, recommend?, decision }) 로만 올린다. 선택지는 꼭 둘이고 첫째가 '한다'다.
//    '고칠 게 있어요'는 needsNote 로 둔다. 추천은 merge 만 recommend 로 정한다(나머지는 늘 없다).
// 3. run 은 실행하기 바로 앞에서 대상(sha·명령 해시·글 지문)을 다시 보고, 달라졌으면 { state: "changed" } 를 준다. 결과를 모르면 스스로 확인해서 돌려준다:
//    던지면 failed 로 적는다. 결과를 PM 에게 알리는 글도 그 handler 가 넣는다.
// 4. recover 는 실행하던 중에 서버가 꺼졌을 때 결과로 확인한다(다시 실행하지 않는다). draft_clear 는 부르지 않고 failed 로 적는다.
// 5. 서버가 스스로 결재에 답하거나 먼저 진행하는 기능(S2 등)은 has(decisionId) 인 카드를 뺀다.
//
// 6. site_login·github_connect 는 답이 아니라 다른 길(routes/site-logins.ts, github-connect.ts)로 끝날 수 있다: 서버가 확인한 뒤 complete 를 부른다. 이 카드들의 답에는 메모를 받지 않는다(refusesNote).
//
// 상태: asked(물음) → running(실행 중) → done·failed. 메모로 답한 카드는 asked 그대로 둔다: 전달하지 못해 다시 열리면 누를 수 있어야 한다. closed 는 서버가 거둔 카드다.
// store.ts 가 이 파일을 부르므로 Store 는 타입으로만 쓴다. orchestrator.ts 는 부르지 않는다.
import type { Database } from "bun:sqlite";
import { isErrorCode, type ErrorCode } from "../shared/error-codes.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import type { AnswerReq, Decision, DecisionChange, DecisionOption, GithubConnectCard, SiteLoginBy, SiteLoginCard, SiteLoginFields, SiteLoginViewOnly, WebBrowserChoice } from "../shared/types.ts";
import type { Baseline } from "./site-login/judge.ts";
import type { NewDecision, Store } from "./store.ts";
import { hostOf } from "./site-login/address.ts";

/** 카드가 가리키는 대상(server_cards.target_json). */
export interface ServerCardTargets {
  /** onto 는 기준 브랜치 대신 카드를 올릴 때 프로젝트 폴더가 선 브랜치에 넣는 카드다. */
  merge: { worktreeId: string; base: string; target: string; requestIds: string[]; /** 넣을 브랜치(카드에 적은 것). */ into?: string; /** 앞 판의 카드: 기준이 아닌 브랜치에 넣을 때만 적었다. */ onto?: string };
  /** remoteSha 는 카드를 만들 때 GitHub 의 끝, public 은 그때 공개 저장소였는가, memberId 는 검사가 실패하면 고칠 팀장(없으면 총괄)이다. */
  push: { repo: string; branch: string; sha: string; remoteSha: string | null; public?: boolean; memberId?: string | null };
  pr: { repo: string; branch: string; sha: string; worktreeId: string | null; title: string; issue: number | null;
    /** PR 의 설명·기준 브랜치·카드를 만들 때 GitHub 의 끝·다시 올리는 PR 의 번호(새 PR 이면 null)·바뀐 파일 수. */
    body?: string; base?: string; remoteSha?: string | null; number?: number | null; files?: number; public?: boolean };
  run_start: { runId: string; hash: string };
  draft_clear: { memberId: string; terminalId: string; draftHash: string };
  /**
   * origin 은 서버가 열린 화면에서 읽은 주소, before 는 카드를 만들 때 본 화면(로그인됐는지 견준다), wrongAt 은 틀린 시각들, asked 는 옛 앱의 '로그인했어요'를 확인하지 못한 수.
   * unsureAt 은 비밀번호를 넣었지만 됐는지 아직 모르는 시각들(틀린 것과 함께 센다), codeAt 은 인증번호가 틀린 시각들, waiting 은 같은 로그인을 기다리는 다른 팀장들, turns 는 팀장마다 이 로그인을 부탁한 실행(깨운 턴의 보고를 그 요청에 붙인다). 넷은 앱에 싣지 않는다.
   * pending 은 브라우저를 받는 동안 올려 아직 화면을 열어 보지 않은 카드다: origin 은 팀장이 준 주소이고 before 는 비었다.
   * 비밀번호·인증번호·아이디는 여기에도 result 에도 적지 않는다.
   */
  site_login: { memberId: string; loginUrl: string; returnUrl?: string; origin: string; domain: string; from?: string; reason: string; newSite: boolean; fields: SiteLoginFields; viewOnly?: SiteLoginViewOnly;
    before: { login: Baseline; back?: Baseline }; wrongAt: number[]; unsureAt?: number[]; codeAt?: number[]; asked: number; waiting?: string[]; turns?: Record<string, string[]>; pending?: boolean; /** 0.5.0: 로그인한 뒤에 대표가 로그인을 지우거나 브라우저를 바꿨다. */ forgotten?: boolean; /** 사이트가 이 브라우저의 로그인을 막은 때. */ refusedAt?: number; /** 0.5.0: 이 로그인을 하는 브라우저. IAMCEO 브라우저면 칸이 없다. */ browser?: WebBrowserChoice };
  /** 0.5.0: waiting·turns 는 site_login 과 같다. 기기 코드와 토큰은 여기에도 result 에도 적지 않는다(result 는 계정 이름뿐). */
  github_connect: { memberId: string; waiting?: string[]; turns?: Record<string, string[]> };
}
export type ServerCardKind = keyof ServerCardTargets;
export type ServerCardState = "asked" | "running" | "done" | "failed" | "closed";

export interface ServerCard<K extends ServerCardKind = ServerCardKind> {
  decisionId: string;
  projectId: string;
  kind: K;
  target: ServerCardTargets[K];
  /** 앱의 '바뀐 파일 보기'가 여는 변경. merge·push·pr 만. */
  change: Omit<DecisionChange, "kind" | "state"> | null;
  state: ServerCardState;
  errorCode: ErrorCode | null;
  result: unknown;
  createdAt: number;
  updatedAt: number;
}

export type ServerCardOutcome<K extends ServerCardKind = ServerCardKind> =
  | { state: "done"; result?: unknown }
  | { state: "failed"; errorCode?: ErrorCode; result?: unknown }
  /**
   * 대상이 카드와 달라져 실행하지 않았다. merge·push·pr 은 카드를 다시 열고 reason 을 적는다. target 을 주면 다음 답은 그 대상에 한다
   * (주지 않으면 다시 눌러도 같은 까닭으로 열린다: 올린 이가 새 카드로 바꿔야 한다). run_start 는 failed, draft_clear 는 closed 로 적는다.
   */
  | { state: "changed"; reason?: ServerTextRef; target?: ServerCardTargets[K]; change?: ServerCard["change"] };

export interface ServerCardHandler<K extends ServerCardKind = ServerCardKind> {
  kind: K;
  /** 대표가 첫 선택지를 눌렀다. 답을 돌려준 뒤 한 번만 부른다. */
  run(card: ServerCard<K>, decision: Decision): Promise<ServerCardOutcome<K>>;
  /** 실행하던 중에 서버가 꺼졌다. 다시 실행하지 말고 지금 상태로 결과를 정한다. */
  recover(card: ServerCard<K>): Promise<ServerCardOutcome<K>>;
}

export interface NewServerCard<K extends ServerCardKind> {
  kind: K;
  target: ServerCardTargets[K];
  change?: Omit<DecisionChange, "kind" | "state">;
  /** 첫 선택지를 추천으로 둔다. merge 이고 '확인할 것'이 없을 때만 듣는다. */
  recommend?: boolean;
  decision: Omit<NewDecision, "rec" | "items" | "options"> & { options: [DecisionOption, DecisionOption] };
}

/** 대표만 답하는 카드. 비서가 대신 답하면 403 owner_only_card. merge 는 지금 길로 PM 에게 간다. */
const OWNER_ONLY: ReadonlySet<ServerCardKind> = new Set(["push", "pr", "run_start", "draft_clear", "site_login", "github_connect"]);
/** 대상이 달라지면 카드를 다시 여는 것. */
const REOPENS: ReadonlySet<ServerCardKind> = new Set(["merge", "push", "pr", "site_login", "github_connect"]);
/** 대표가 다른 화면에서 로그인하는 카드. 다시 열려도 묻는 것이 같고, 답에 메모를 받지 않는다. */
const SIGN_INS: ReadonlySet<ServerCardKind> = new Set(["site_login", "github_connect"]);
/** Decision.change 를 싣는 것. */
const CHANGES: ReadonlySet<ServerCardKind> = new Set(["merge", "push", "pr"]);

type Row = { decision_id: string; project_id: string; kind: ServerCardKind; target_json: string; state: ServerCardState; error_code: string | null; result_json: string | null; created_at: number; updated_at: number };
const parse = (text: string | null): unknown => { try { return text === null ? null : JSON.parse(text); } catch { return null; } };

export class ServerCards {
  private readonly handlers = new Map<ServerCardKind, ServerCardHandler<any>>();
  private readonly tasks = new Set<Promise<void>>();
  /** server_cards 줄이 있는 결재. 결재를 읽을 때마다 표를 묻지 않게 한다. 지워진 것이 남아도 해가 없다. */
  private known: Set<string> | null = null;
  constructor(private readonly store: Store) {}

  register<K extends ServerCardKind>(handler: ServerCardHandler<K>): void { this.handlers.set(handler.kind, handler); }

  // ---- 올리기·찾기 ----
  ask<K extends ServerCardKind>(input: NewServerCard<K>): Decision {
    if (!this.handlers.has(input.kind)) throw new Error(`등록하지 않은 서버 카드입니다: ${input.kind}`);
    const { options, ...decision } = input.decision;
    const rec = input.kind === "merge" && input.recommend && !input.change?.risks.length ? options[0].k : null;
    // 알림과 소식을 만들기 전에 적어 첫 사건부터 change 와 siteLogin 이 실린다. 만든 뒤 판을 올리면 방금 만든 결재 알림이 옛 판의 것이 되어 거둬진다.
    return this.store.createDecision({ ...decision, options, rec, prepare: card => {
      decision.prepare?.(card);
      const now = Date.now();
      this.store.db.query("INSERT INTO server_cards (decision_id, project_id, kind, target_json, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'asked', ?, ?)")
        .run(card.id, card.projectId, input.kind, targetJson(input.target, input.change ?? null), now, now);
      this.ids().add(card.id);
    } });
  }

  get(decisionId: string): ServerCard | null {
    if (!this.has(decisionId)) return null;
    const row = this.store.db.query<Row, [string]>("SELECT * FROM server_cards WHERE decision_id = ?").get(decisionId);
    return row ? toCard(row) : null;
  }
  has(decisionId: string): boolean { return this.ids().has(decisionId); }

  /** 이 종류의 카드(새것부터). 같은 글로 다시 묻지 않으려고 지난 카드를 찾을 때도 쓴다. */
  list<K extends ServerCardKind>(kind: K, projectId: string): ServerCard<K>[] {
    return this.store.db.query<Row, [string, string]>("SELECT * FROM server_cards WHERE kind = ? AND project_id = ? ORDER BY created_at DESC, rowid DESC").all(kind, projectId).map(row => toCard(row) as ServerCard<K>);
  }

  /** 더 물을 까닭이 없어진 카드를 거둔다(기능을 끔, 저절로 풀림). 이미 답했거나 닫힌 카드면 아무것도 하지 않는다. */
  withdraw(decisionId: string, reason: ServerTextRef): boolean {
    return this.store.transaction(() => {
      const card = this.get(decisionId);
      if (card?.state !== "asked" || this.store.getDecision(decisionId)?.status !== "open") return false;
      this.write(decisionId, "closed");
      this.store.closeDecision(decisionId, { kind: "obsolete", reason, by: "시스템" });
      return true;
    });
  }

  // ---- 답 ----
  /** 비서가 대신 답할 수 없는 카드인가. */
  ownerOnly(decisionId: string): boolean {
    const card = this.get(decisionId);
    return !!card && OWNER_ONLY.has(card.kind);
  }

  /** 서버가 이 답을 실행기 없이 처리하는가. 참이면 http 가 연결을 보지 않는다. run_start 의 답은 팀장에게도 가므로 아니다. */
  handles(decisionId: string, req: AnswerReq): boolean {
    const card = this.carried(decisionId, req);
    return !!card && card.kind !== "run_start";
  }

  /**
   * 대표의 답. 서버가 맡으면 그 카드를, 아니면 null 을 준다(보통 결재 길). 한 거래에서 asked → running 으로 바꾼 쪽만 실행하고, 실행은 답을 돌려준 뒤에 한다.
   * deliver 는 보통 결재 길이다. run_start 의 답은 지금처럼 팀장에게도 간다.
   */
  answer(decisionId: string, req: AnswerReq, deliver: () => Decision): Decision | null {
    const card = this.carried(decisionId, req);
    if (!card) return null;
    if (card.kind === "run_start") {
      // 먼저 맡고 전달한다. 전달하지 못하면(다른 답·바뀐 판) 도로 놓는다. 그 사이에 서버가 꺼지면 recover 가 결재의 상태를 보고 놓는다.
      if (!this.claim(decisionId)) return null;
      let decision: Decision;
      try { decision = deliver(); } catch (e) { this.write(decisionId, "asked"); throw e; }
      this.start(decisionId);
      return decision;
    }
    // 대상이 달라져 다시 연 카드는 지금 판을 보고 누른 답만 받는다. 판을 싣지 않은 답은 앞 대상을 보고 누른 것일 수 있다(두 기기가 함께 누름): decision_changed.
    // 로그인 카드는 다시 열려도 묻는 것이 같다(로그인됐는지). 판을 모르는 옛 앱이 막히지 않게 그대로 받는다.
    if (card.errorCode === "server_card_changed" && !SIGN_INS.has(card.kind) && !req.expectedVersion) req = { ...req, expectedVersion: "none" };
    const go = this.choice(decisionId, req) === this.store.requireDecision(decisionId).options[0]?.k;
    const { decision, changed } = this.store.transaction(() => {
      const answered = this.store.answerDecision(decisionId, req);
      if (!answered.changed) return answered;
      if (go) { if (!this.claim(decisionId)) throw new Error(`이미 실행한 서버 카드입니다: ${decisionId}`); } else this.write(decisionId, "closed");
      return { decision: this.store.setDecisionStatus(decisionId, "delivered"), changed: true };
    });
    if (changed && go) this.start(decisionId);
    return decision;
  }

  /** 대표가 누른 버튼 글을 다른 일의 허락으로 다시 쓸 수 없는 카드인가(flows/member.ts findQuoteSource). 대표가 쓴 메모는 지금처럼 대표 말이다. */
  choiceSpent(decisionId: string): boolean {
    const card = this.get(decisionId);
    return !!card && (OWNER_ONLY.has(card.kind) || card.state !== "asked");
  }

  /**
   * 대표가 다시 열 수 없는 카드인가. 서버가 거둔 카드는 다시 열어도 실행하지 않으므로, 누른 답이 보통 결재로 PM 에게 가서 카드에 없던 변경의 허락이 된다.
   * PM 이 닫은 반영 카드는 다시 열 수 있다(누르면 대상을 다시 본다). 같은 작업본을 묻는 다른 카드가 열려 있거나 실행 중이면 그 카드에 답해야 한다.
   */
  cannotReopen(decisionId: string): boolean {
    const card = this.get(decisionId);
    if (!card) return false;
    if (card.state === "closed") return true;
    if (card.kind !== "merge") return false;
    const { worktreeId } = (card as ServerCard<"merge">).target;
    return this.list("merge", card.projectId).some(other => other.decisionId !== decisionId && other.target.worktreeId === worktreeId
      && (other.state === "running" || (other.state === "asked" && this.store.getDecision(other.decisionId)?.status === "open")));
  }

  /** Decision.change. */
  changeOf(decisionId: string): DecisionChange | null {
    const card = this.get(decisionId);
    if (!card?.change || card.state === "closed" || !CHANGES.has(card.kind)) return null;
    return { kind: card.kind as DecisionChange["kind"], ...card.change, state: card.state };
  }

  /** 메모나 첨부가 붙은 답을 받지 않는 카드인가: 비밀번호를 적기 쉬운 자리다. 답을 저장하기 전에 본다. */
  refusesNote(decisionId: string, req: Pick<AnswerReq, "note" | "fileIds" | "items">): boolean {
    if (!req.note?.trim() && !req.fileIds?.length && !req.items) return false;
    const card = this.get(decisionId);
    return !!card && SIGN_INS.has(card.kind);
  }

  /** 서버가 할 일을 이미 끝내고 결과까지 확인한 카드를 닫는다(site_login·github_connect). 첫 선택지로 답한 것과 같다. 이미 답했거나 닫힌 카드면 아무것도 하지 않는다. */
  complete(decisionId: string, result: unknown): boolean {
    return this.store.transaction(() => {
      const card = this.get(decisionId), decision = this.store.getDecision(decisionId);
      if (card?.state !== "asked" || decision?.status !== "open") return false;
      this.write(decisionId, "done", null, result);
      this.store.answerDecision(decisionId, { choice: decision.options[0]!.k });
      this.store.setDecisionStatus(decisionId, "delivered");
      return true;
    });
  }

  /** 묻고 있는 카드의 대상을 고친다(실제로 열린 주소가 달라짐, 틀린 수). 앱에 다시 보낸다. quiet 는 앱에 싣지 않는 칸만 고칠 때다. */
  retarget<K extends ServerCardKind>(card: ServerCard<K>, patch: Partial<ServerCardTargets[K]>, quiet = false): void {
    this.store.transaction(() => {
      const now = this.get(card.decisionId) as ServerCard<K> | null;
      if (!now) return;
      this.store.db.query("UPDATE server_cards SET target_json = ? WHERE decision_id = ?").run(targetJson({ ...now.target, ...patch }, now.change), card.decisionId);
      if (!quiet && this.store.getDecision(card.decisionId)?.status === "open") this.store.touchDecision(card.decisionId);
    });
  }

  /** Decision.siteLogin. open 은 결재가 아직 열려 있는가. */
  siteLoginOf(decisionId: string, who: string, open: boolean): SiteLoginCard | null {
    const card = this.get(decisionId) as ServerCard<"site_login"> | null;
    if (card?.kind !== "site_login") return null;
    const { origin, domain, from, reason, newSite, fields, viewOnly, browser } = card.target, by = (card.result as { by?: SiteLoginBy } | null)?.by;
    const state = card.state === "done" ? "done" : card.state === "running" ? "checking" : card.state === "asked" && open ? "asked" : "closed";
    return { origin, host: hostOf(origin), domain, ...(from ? { from } : {}), reason, by: who, ...(newSite ? { newSite: true as const } : {}), fields, ...(viewOnly ? { viewOnly } : {}), state, ...(state === "done" && by ? { doneBy: by } : {}), ...(browser ? { browser } : {}) };
  }

  /** Decision.githubConnect. */
  githubConnectOf(decisionId: string, open: boolean): GithubConnectCard | null {
    const card = this.get(decisionId);
    if (card?.kind !== "github_connect") return null;
    // running 은 옛 앱의 '연결했어요'를 확인하는 짧은 동안이다. 아직 연결된 것이 아니다.
    const state = card.state === "done" ? "done" : card.state === "running" || card.state === "asked" && open ? "open" : "closed";
    return { state, account: state === "done" ? (card.result as { account?: string } | null)?.account ?? null : null };
  }

  /** 대표가 이 카드에서 '하지 않기'를 고른 지 withinMs 안이고 그 뒤 이 프로젝트에 새로 말하지 않았는가. 그러면 같은 것을 다시 묻지 않는다. */
  declinedLately(decisionId: string, withinMs: number, now: number): boolean {
    const decision = this.store.getDecision(decisionId);
    if (!decision?.answeredAt || decision.choice !== "skip" || now - Date.parse(decision.answeredAt) > withinMs) return false;
    return !this.store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND mine = 1 AND at > ? LIMIT 1").get(decision.projectId, decision.answeredAt);
  }

  // ---- 다시 켜졌을 때 ----
  /** 실행하던 카드를 결과로 확인한다. 기능을 모두 등록하고 실행기가 돌아온 뒤 한 번 부른다(bin/iamceo.ts). 기다리지 않는다. */
  recover(): void {
    if (!this.ids().size) return;
    for (const row of this.store.db.query<Row, []>("SELECT * FROM server_cards WHERE state = 'running' ORDER BY created_at, rowid").all()) {
      const card = toCard(row), handler = this.handlers.get(card.kind);
      // 맡기만 하고 답을 적기 전에 꺼졌다(run_start).
      if (this.store.getDecision(card.decisionId)?.status === "open") this.write(card.decisionId, "asked");
      else if (card.kind === "draft_clear") this.settle(card, { state: "failed", result: { restarted: true } });
      else if (handler) this.track(card, () => handler.recover(card));
      else console.warn(`[cards] 실행하던 카드를 확인할 기능이 없어 그대로 둡니다: ${card.decisionId} ${card.kind}`);
    }
  }

  /** 지금 도는 실행이 모두 끝날 때까지 기다린다(시험과 종료). */
  async idle(): Promise<void> { while (this.tasks.size) await Promise.all(this.tasks); }

  // ---- 안쪽 ----
  private ids(): Set<string> {
    if (this.known) return this.known;
    // 표가 아직 없는 DB(이주 도중)면 담아 두지 않고 다음에 다시 본다.
    if (!this.store.db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'server_cards'").get()) return new Set();
    return this.known = new Set(this.store.db.query<{ id: string }, []>("SELECT decision_id AS id FROM server_cards").all().map(row => row.id));
  }

  private choice(decisionId: string, req: AnswerReq): string | null {
    return req.choice?.trim() || (req.batch ? this.store.getDecision(decisionId)?.rec ?? null : null);
  }

  /** 이 답을 서버가 맡는 카드. 첫 선택지를 고르고 메모·첨부가 없을 때만이다(draft_clear 는 두 선택지 모두). */
  private carried(decisionId: string, req: AnswerReq): ServerCard | null {
    const card = this.get(decisionId);
    if (card?.state !== "asked" || !this.handlers.has(card.kind) || req.note?.trim() || req.fileIds?.length || req.items) return null;
    const decision = this.store.getDecision(decisionId), choice = this.choice(decisionId, req);
    if (decision?.status !== "open" || this.store.getProject(decision.projectId)?.archived) return null;
    const known = card.kind === "draft_clear" ? decision.options.some(option => option.k === choice) : decision.options[0]?.k === choice;
    return choice && known ? card : null;
  }

  private claim(decisionId: string): boolean {
    return this.store.db.query("UPDATE server_cards SET state = 'running', error_code = NULL, result_json = NULL, updated_at = ? WHERE decision_id = ? AND state = 'asked'").run(Date.now(), decisionId).changes === 1;
  }
  private write(decisionId: string, state: ServerCardState, errorCode: ErrorCode | null = null, result: unknown = null): void {
    this.store.db.query("UPDATE server_cards SET state = ?, error_code = ?, result_json = ?, updated_at = ? WHERE decision_id = ?")
      .run(state, errorCode, result === null || result === undefined ? null : JSON.stringify(result), Date.now(), decisionId);
  }

  private start(decisionId: string): void {
    const card = this.get(decisionId)!, handler = this.handlers.get(card.kind)!, decision = this.store.requireDecision(decisionId);
    // 답을 먼저 돌려준다: 요청의 남은 일(같은 답인지 다시 보기)이 끝나기 전에 카드가 다시 열리면 앱에는 '결재가 변경되었습니다'가 뜬다.
    this.track(card, async () => { await new Promise<void>(resolve => setImmediate(resolve)); return handler.run(card, decision); });
  }

  private track(card: ServerCard, work: () => Promise<ServerCardOutcome>): void {
    const task = (async () => {
      let outcome: ServerCardOutcome;
      try { outcome = await work(); } catch (e) {
        const code = (e as { code?: unknown } | null)?.code;
        console.warn(`[cards] 카드를 실행하지 못했습니다: ${card.decisionId} ${card.kind}:`, (e as Error)?.message ?? e);
        outcome = { state: "failed", ...(isErrorCode(code) ? { errorCode: code } : {}) };
      }
      try { this.settle(card, outcome); } catch (e) { console.warn(`[cards] 결과를 적지 못했습니다: ${card.decisionId}:`, (e as Error)?.message ?? e); }
    })();
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }

  private settle({ decisionId }: ServerCard, outcome: ServerCardOutcome): void {
    this.store.transaction(() => {
      const card = this.get(decisionId);
      if (card?.state !== "running") return;
      if (outcome.state === "changed" && REOPENS.has(card.kind)) {
        this.write(decisionId, "asked", "server_card_changed");
        if (outcome.target || outcome.change !== undefined) {
          this.store.db.query("UPDATE server_cards SET target_json = ? WHERE decision_id = ?")
            .run(targetJson(outcome.target ?? card.target, outcome.change === undefined ? card.change : outcome.change), decisionId);
        }
        this.store.reopenDecision(decisionId, outcome.reason ?? textRef("card.server_changed"));
        return;
      }
      if (outcome.state === "changed") this.write(decisionId, card.kind === "draft_clear" ? "closed" : "failed", "server_card_changed");
      else this.write(decisionId, outcome.state, outcome.state === "failed" ? outcome.errorCode ?? null : null, outcome.result);
      if (card.change || SIGN_INS.has(card.kind)) this.store.touchDecision(decisionId);
    });
  }
}

/** 대상의 칸을 그대로 펼쳐 적고, 변경이 있으면 change 하나를 더한다. */
const targetJson = (target: ServerCard["target"], change: ServerCard["change"]): string => JSON.stringify({ ...target, ...(change ? { change } : {}) });

function toCard(row: Row): ServerCard {
  const { change, ...target } = (parse(row.target_json) ?? {}) as Record<string, unknown> & { change?: ServerCard["change"] };
  return { decisionId: row.decision_id, projectId: row.project_id, kind: row.kind, target: target as unknown as ServerCard["target"], change: change ?? null, state: row.state,
    errorCode: isErrorCode(row.error_code) ? row.error_code : null, result: parse(row.result_json), createdAt: row.created_at, updatedAt: row.updated_at };
}

const books = new WeakMap<Database, ServerCards>();
/** 이 저장소의 서버 카드(같은 DB 면 같은 것). */
export function serverCards(store: Store): ServerCards {
  let found = books.get(store.db);
  if (!found) { found = new ServerCards(store); books.set(store.db, found); }
  return found;
}
