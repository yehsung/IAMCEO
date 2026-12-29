// 0.5.0: 요청 하나의 과정(GET /api/projects/:id/requests/:rid/steps). 새로 적는 것도 AI 를 부르는 일도 없다. 이미 있는 기록만 읽는다.
//
// 어디서 읽는가
// - 큰 마디: 요청 줄(owner_requests), 이어진 지시(owner_request_links)와 그 전달, 팀장이 쓴 글(messages), PM 이 막힘으로 알린 소식(owner_digest_items).
// - 잔 단계: 직원의 대화 기록 파일(runner/session-steps.ts). 활동 표(activity)에는 턴의 시작·끝과 서버의 알림만 있고, 직원이 부른 도구는 적히지 않는다
//   (CLI 를 실행 엔진의 터미널에서 돌리는 지금 방식에서는 서버가 도구 호출을 보지 못한다).
//
// 요청과 활동을 잇는 법
// - 실행(execution_journal, 봉투 하나 = 실행 하나)에 실린 전달로 가른다. 이 요청의 전달(PM 에게 넣은 요청·덧붙임, 이어진 지시, 항목을 맡긴 답)이 실린 실행과,
//   그 실행을 잇는 서버 글(보고 보완·끊긴 턴 이어가기·맡긴 빌드의 끝)이나 그 실행이 올린 결재의 답이 실린 뒤 실행만 이 요청의 것이다.
// - 다른 일(다른 요청의 지시, 요청이 아닌 지시, 대표가 직접 한 말)이 처음부터 함께 실린 실행은 통째로 뺀다. 어느 줄이 어느 일의 것인지 알 수 없다.
//   도는 가운데 다른 일이 끼어들었으면 그때까지만 센다. 사람이 터미널에 직접 친 글과, 이 요청이 돌리지 않은 뒤 작업이 끝났다는 알림도 그렇다(settle).
//   깨우지 않는 알림은 일이 아니라서 세지 않는다.
// - 뺀 실행에서도 맡김·시작·보고처럼 요청에 직접 이어진 마디는 그대로 보인다.
import type { Delivery, Member, OwnerRequest, RequestDoing, RequestStep, RequestStepsResult, RequestWorkResult, RequestWorkStep } from "../shared/types.ts";
import { isResumeText } from "./api-outage.ts";
import { partialAnswerOf } from "./decision-items.ts";
import { REQUEST_AMEND_HEAD } from "./delivery-text.ts";
import { readSteps, type RawStep, type SessionLog, type StepCursor } from "./runner/session-steps.ts";
import { redactSecrets } from "./secret-mask.ts";
import { clipLine } from "./secretary-book.ts";
import { requestDeliveries } from "./secretary-conversation.ts";
import type { ExecutionJournal, Store } from "./store.ts";
import { executionAt, supplementSource, wokenTurns } from "./turn-chain.ts";

/** 한 쪽의 큰 마디 수. */
export const STEPS_PAGE = 60;
/** 한 번에 주는 잔 단계 수. */
export const WORK_PAGE = 100;
/** 마디에 보이는 글의 길이. */
const TEXT_MAX = 200;
const WORK_TEXT_MAX = 140;
/** 한 번에 기록을 읽는 시간. 넘으면 total 을 비우고 다음에 이어 읽는다. */
const READ_BUDGET_MS = 2_500;
/** 끝난 실행의 기록을 더 읽지 않는 때(끝난 뒤 늦게 덧붙는 줄을 기다린다). */
const SETTLE_MS = 10_000;
/** 초까지만 있는 시각과 받았다는 확인이 늦은 만큼. 이 안의 단계는 '시작' 앞에 두지 않는다. */
const START_LAG_MS = 3_000;
/** 기억해 두는 실행 수. 지금 보고 있는 요청의 것은 이보다 많아도 버리지 않는다. */
const KEPT_RUNS = 600;
/** Claude 가 뒤로 돌린 일을 남기고 닫은 턴(orchestrator.ts CLAUDE_BACKGROUND_REASON 과 같은 값). 그 일이 끝나면 스스로 이어서 한다. */
const BACKGROUND = "claude_background_task";

/**
 * 이 요청의 것이 분명한 실행 하나의 구간(ms). to 가 null 이면 지금 돈다. tail 은 턴이 끝난 뒤 뒤 작업으로 스스로 이어 간 구간의 끝(null 이면 지금까지)이다.
 * reach 는 이 요청의 것으로 보는 끝(지금까지면 Infinity)이고, 기록을 읽은 뒤에 정해진다(settle).
 */
interface Span { run: ExecutionJournal; from: number; to: number | null; tail?: { to: number | null }; reach: number }
/** 실행 하나의 기록을 읽은 자리. done 은 다 읽은 구간의 끝(ms)이고, 도는 중이거나 끝난 지 얼마 안 됐으면 null. */
interface Read { cursor: StepCursor | null; done: number | null; busy: Promise<void> | null }
interface Gathered {
  spans: Span[];
  /** 직원마다 이 요청의 전달이 실린 실행(다른 일과 섞인 것도). */
  carried: { run: ExecutionJournal; pure: boolean }[];
}
interface Note { id: string; at: string; kind: string; title: string; body: string; who: string; memberId: string | null }
interface Work { member: Member | null; memberId: string; from: number; to: number | null; rows: { run: string; raw: RawStep; n: number }[] }

/** 팀장이 쓴 글의 종류 → 마디. 그 밖의 종류(결재 등)는 마디가 아니다. */
const NOTE_KIND: Partial<Record<string, RequestStep["kind"]>> = { "진행": "news", "알림": "news", "막힘": "blocked", "완료": "reported" };

const ms = (iso: string | null | undefined): number => iso ? Date.parse(iso) : NaN;
const iso = (at: number): string => new Date(at).toISOString();
const shown = (text: string, max = TEXT_MAX): string => clipLine(redactSecrets(text), max);

export class RequestSteps {
  /** 실행마다 읽은 자리. 끝난 실행은 구간이 늘지 않는 한(요청이 다시 열림) 다시 읽지 않는다. 서버가 다시 뜨면 비고, 다시 물을 때 또 읽는다. */
  private readonly reads = new Map<string, Read>();
  /** 지금 답을 만들고 있는 요청들의 실행. 이 자리는 버리지 않는다. */
  private readonly viewing = new Set<ReadonlySet<string>>();

  constructor(private readonly store: Store, private readonly logOf: (member: Member, sessionId: string) => SessionLog | null) {}

  async list(request: OwnerRequest, before: string | null, now = Date.now()): Promise<RequestStepsResult | null> {
    return this.look(request, now, (gathered, complete) => this.page(request, gathered, complete, before, now));
  }
  private page(request: OwnerRequest, gathered: Gathered, complete: boolean, before: string | null, now: number): RequestStepsResult | null {
    const steps = this.timeline(this.marks(request, gathered), gathered, now);
    const end = before === null ? steps.length : steps.findIndex(({ step }) => step.id === before);
    if (end < 0) return null;
    const start = Math.max(0, end - STEPS_PAGE);
    return {
      steps: steps.slice(start, end).map(({ step }) => step), earlier: start,
      total: complete ? steps.reduce((sum, { step }) => sum + (step.kind === "work" ? step.count! : 1), 0) : null,
      doing: this.doing(request, gathered, now),
    };
  }

  async work(request: OwnerRequest, id: string, from: number, now = Date.now()): Promise<RequestWorkResult | null> {
    const work = await this.look(request, now, gathered => this.timeline(this.marks(request, gathered), gathered, now).find(({ step }) => step.kind === "work" && step.id === id)?.work);
    if (!work) return null;
    const rows = rowsOf(work);
    return { steps: rows.slice(from, from + WORK_PAGE), next: from + WORK_PAGE < rows.length ? from + WORK_PAGE : null };
  }

  /** 이 요청의 기록을 읽고 답을 만든다. 실행이 KEPT_RUNS 보다 많은 요청도 답을 만드는 동안과 다음에 물을 때 처음부터 다시 읽지 않게, 다른 요청의 것부터 버린다. */
  private async look<R>(request: OwnerRequest, now: number, make: (gathered: Gathered, complete: boolean) => R): Promise<R> {
    const gathered = this.gather(request), runs = new Set(gathered.spans.map(span => span.run.runId));
    this.viewing.add(runs);
    try { return make(gathered, await this.read(gathered.spans, now)); }
    finally { this.trim(); this.viewing.delete(runs); }
  }

  // ---- 요청에 이어진 실행 ----
  private gather(request: OwnerRequest): Gathered {
    const toPm = requestDeliveries(this.store, request).map(d => d.id);
    const items = this.itemDeliveries(request.id);
    const seeds = new Set([...toPm, ...request.links.map(link => link.deliveryId), ...items]);
    // 한 전달이 다른 요청에도 이어졌으면 어느 요청의 일인지 가릴 수 없다.
    const shared = new Set(this.store.db.query<{ id: string }, [string, string]>("SELECT DISTINCT delivery_id AS id FROM owner_request_links WHERE request_id <> ? AND delivery_id IN (SELECT value FROM json_each(?))")
      .all(request.id, JSON.stringify([...seeds])).map(row => row.id));
    const reports = new Set(request.links.flatMap(link => link.reportMessageId ?? []));
    const out: Gathered = { spans: [], carried: [] };
    for (const memberId of new Set([...request.pmId ? [request.pmId] : [], ...request.links.map(link => link.memberId)])) {
      const runs = this.runsOf(memberId, request);
      const mine = new Set<string>();
      runs.forEach((run, index) => {
        const next = runs[index + 1] ?? null, previous = runs[index - 1] ?? null;
        // 봉투에 처음부터 실린 전달. 나머지는 도는 가운데 받은 것이다. 봉투 기록이 지워졌으면 모두 처음부터 실린 것으로 본다.
        const opened = new Set(this.store.db.query<{ id: string }, [string]>("SELECT delivery_id AS id FROM delivery_dispatch_items WHERE dispatch_id = ?").all(run.runId).map(row => row.id));
        let owns = false, direct = false, mixed = false, cut = Infinity;
        for (const id of run.deliveryIds) {
          const first = !opened.size || opened.has(id), d = this.store.getDelivery(id);
          const whose = shared.has(id) ? "both" : seeds.has(id) || (d !== null && this.continues(d, memberId, previous, mine, reports)) ? "ours" : !d || works(this.store, d) ? "other" : null;
          if (seeds.has(id)) direct = true;
          if (whose === "ours") { if (first) owns = true; else if (!owns) mixed = true; }
          else if (whose === "both") mixed = true;
          else if (whose === "other") { if (first) mixed = true; else cut = Math.min(cut, this.enteredAt(id, d, run)); }
        }
        const pure = owns && !mixed;
        if (owns || direct) out.carried.push({ run, pure });
        if (!pure) return;
        mine.add(run.runId);
        const from = ms(run.createdAt), nextAt = next ? ms(next.createdAt) : null;
        const ended = run.phase === "ended" || run.phase === "interrupted" ? ms(run.endedAt ?? run.updatedAt ?? run.createdAt) : null;
        const closed = request.closedAt ? ms(request.closedAt) : null;
        const stops = [ended, nextAt, closed, Number.isFinite(cut) ? cut : null].filter((at): at is number => at !== null);
        const to = stops.length ? Math.max(from, Math.min(...stops)) : null;
        // 뒤로 돌린 일을 남기고 닫은 턴: 다음 실행 앞까지 스스로 이어서 한 일도 이 요청의 것이다. 끼어든 일이 있으면 가릴 수 없다.
        const tail = run.reason === BACKGROUND && run.phase === "ended" && !Number.isFinite(cut)
          ? { to: nextAt === null || closed === null ? nextAt ?? closed : Math.min(nextAt, closed) } : undefined;
        out.spans.push({ run, from, to, reach: to ?? Infinity, ...(tail ? { tail } : {}) });
      });
    }
    return out;
  }

  /** 항목을 맡긴 전달(지시·결재 답). 표가 없으면 빈 목록. */
  private itemDeliveries(requestId: string): string[] {
    try {
      return this.store.db.query<{ id: string }, [string]>("SELECT DISTINCT l.delivery_id AS id FROM request_item_links l JOIN request_items i ON i.id = l.item_id WHERE i.request_id = ?").all(requestId).map(row => row.id);
    } catch { return []; }
  }

  private runsOf(memberId: string, request: OwnerRequest): ExecutionJournal[] {
    const until = request.closedAt ?? "9";
    // 요청 바로 앞의 실행도 읽는다. 그 턴이 아직 돌고 있으면 이 요청의 지시가 끼어들 수 있다.
    // 끝난 요청이면 그 뒤의 실행 하나도 읽는다(마지막 구간이 어디서 끝나는지 안다). 끝난 뒤의 실행이라 이 요청의 전달은 실리지 않는다.
    return this.store.db.query<{ id: string }, [string, string, string]>(`SELECT run_id AS id FROM execution_journal WHERE member_id = ?1
        AND created_at >= COALESCE((SELECT MAX(created_at) FROM execution_journal WHERE member_id = ?1 AND created_at < ?2), ?2)
        AND created_at <= COALESCE((SELECT MIN(created_at) FROM execution_journal WHERE member_id = ?1 AND created_at > ?3), ?3) ORDER BY rowid`)
      .all(memberId, request.createdAt, until).flatMap(row => this.store.getExecutionJournal(row.id) ?? []);
  }

  /** 이 요청의 앞 실행을 잇는 전달인가. */
  private continues(d: Delivery, memberId: string, previous: ExecutionJournal | null, mine: ReadonlySet<string>, reports: ReadonlySet<string>): boolean {
    if (d.kind === "report") return d.refType === "message" && !!d.refId && reports.has(d.refId);
    if (d.kind === "system") {
      const source = supplementSource(d.text);
      if (source) return mine.has(source);
      const woken = wokenTurns(this.store, d);
      if (woken.length) return woken.every(id => mine.has(id));
      return isResumeText(d.text) && !!previous && mine.has(previous.runId);
    }
    const partial = d.kind === "answer" ? partialAnswerOf(d) : null;
    if (d.kind !== "answer" || (d.refType !== "decision" && !partial)) return false;
    const decision = this.store.getDecision(partial?.decisionId ?? d.refId ?? "");
    const asked = decision?.memberId === memberId ? executionAt(this.store, memberId, decision.createdAt) : null;
    return !!asked && mine.has(asked.runId);
  }

  /** 도는 턴에 끼워 넣은 때. 받았다는 확인이 늦게 올 수 있어 넣기 시작한 때를 먼저 본다. */
  private enteredAt(id: string, d: Delivery | null, run: ExecutionJournal): number {
    const sent = this.store.db.query<{ at: string | null }, [string]>("SELECT MIN(x.created_at) AS at FROM delivery_dispatch_items i JOIN delivery_dispatches x ON x.id = i.dispatch_id WHERE i.delivery_id = ?").get(id)?.at;
    const at = Math.min(...[ms(sent), ms(d?.deliveredAt)].filter(Number.isFinite));
    return Number.isFinite(at) ? at : ms(run.createdAt);
  }

  // ---- 큰 마디 ----
  private marks(request: OwnerRequest, { spans, carried }: Gathered): RequestStep[] {
    const out: RequestStep[] = [], seen = new Set<string>();
    const who = (memberId: string, name?: string | null): Partial<RequestStep> => {
      if (memberId === request.pmId) return { memberId, pm: true };
      const now = name ?? this.store.getMember(memberId)?.name ?? this.signed(request.projectId, memberId);
      return { memberId, ...(now ? { memberName: now } : {}) };
    };
    out.push({ id: "handed", kind: "handed", at: request.createdAt });
    for (const d of requestDeliveries(this.store, request)) if (REQUEST_AMEND_HEAD.test(d.text)) out.push({ id: `amended:${d.id}`, kind: "amended", at: d.createdAt });
    const reports = new Map<string, string>();
    const given = new Set<string>();
    for (const link of request.links) {
      if (this.withdrawn(link.deliveryId)) continue;
      const report = link.reportMessageId ? this.note(link.reportMessageId) : null;
      if (report) reports.set(report.id, link.memberId);
      const by = who(link.memberId, link.memberName ?? report?.who);
      out.push({ id: `assigned:${link.deliveryId}`, kind: "assigned", at: link.createdAt, ...by, ...(given.has(link.memberId) ? { again: true as const } : {}) });
      given.add(link.memberId);
      const run = carried.find(one => one.run.memberId === link.memberId && one.run.deliveryIds.includes(link.deliveryId) && one.run.startedAt)?.run;
      const at = run ? run.startedAt : this.store.getDelivery(link.deliveryId)?.deliveredAt;
      // 한 턴에 지시 여럿이 함께 들어갔으면 시작은 한 번이다. 하던 턴에 끼워 넣은 지시는 새로 시작한 것이 아니다.
      const key = run?.runId ?? link.deliveryId;
      if (at && at >= link.createdAt && !seen.has(key)) { seen.add(key); out.push({ id: `started:${key}`, kind: "started", at, ...by }); }
    }
    // 팀장이 쓴 글: 이 요청의 것이 분명한 구간에 쓴 것과, 서버가 이 요청의 보고로 이은 것.
    for (const memberId of new Set(spans.map(span => span.run.memberId))) if (memberId !== request.pmId) {
      const own = spans.filter(span => span.run.memberId === memberId), first = Math.min(...own.map(span => span.from));
      for (const row of this.notesOf(memberId, iso(first))) if (own.some(span => ms(row.at) >= span.from && ms(row.at) <= span.reach)) reports.set(row.id, memberId);
    }
    for (const [id, memberId] of reports) {
      const note = this.note(id), kind = note && NOTE_KIND[note.kind];
      if (kind) out.push({ id: `${kind}:${id}`, kind, at: note.at, ...who(memberId, note.who), text: shown(note.title || note.body), messageId: id });
    }
    // PM 이 막힘으로 정한 것.
    for (const row of this.store.db.query<{ id: string }, [string]>("SELECT DISTINCT ref_id AS id FROM owner_digest_items WHERE request_id = ? AND kind = 'request_blocked' AND ref_type = 'message' AND ref_id IS NOT NULL").all(request.id)) {
      const note = reports.has(row.id) ? null : this.note(row.id);
      if (note) out.push({ id: `blocked:${row.id}`, kind: "blocked", at: note.at, ...who(note.memberId ?? ""), text: shown(note.title || note.body), messageId: row.id });
    }
    if (request.closedAt) out.push({
      id: request.stage === "dropped" ? "dropped" : "done", kind: request.stage === "dropped" ? "dropped" : "done", at: request.closedAt,
      ...(request.closeNote ? { text: shown(request.closeNote) } : {}), ...(request.resultMessageId ? { messageId: request.resultMessageId } : {}),
    });
    out.sort(byTime);
    return this.unblocked(request, out, carried);
  }

  /** 막힌 뒤 다시 맡겼거나 결재의 답이 들어간 때에 '풀림'을 더한다(요청 단계가 실제로 풀리는 두 길, secretary-book.ts addLink·delivered). */
  private unblocked(request: OwnerRequest, marks: RequestStep[], carried: Gathered["carried"]): RequestStep[] {
    const answers = carried.filter(one => one.pure).flatMap(({ run }) => run.deliveryIds.flatMap(id => this.store.getDelivery(id) ?? []))
      .filter(d => d.kind === "answer" && d.deliveredAt).map(d => ({ at: d.deliveredAt!, memberId: d.memberId }));
    const out: RequestStep[] = [];
    let stuck: RequestStep | null = null;
    const free = (at: string) => { out.push({ id: `unblocked:${stuck!.id}`, kind: "unblocked", at }); stuck = null; };
    for (const mark of marks) {
      const answered = stuck && answers.find(a => a.memberId === stuck!.memberId && a.at > stuck!.at && a.at <= mark.at);
      if (answered) free(answered.at);
      if (stuck && mark.kind === "assigned") free(mark.at);
      out.push(mark);
      if (mark.kind === "blocked") stuck = mark;
    }
    const late = stuck && request.stage !== "blocked" ? answers.find(a => a.memberId === stuck!.memberId && a.at > stuck!.at) : null;
    if (late) free(late.at);
    return out;
  }

  /** 닫힌 직원의 이름: 그 직원이 쓴 마지막 글의 이름. */
  private signed(projectId: string, memberId: string): string | undefined {
    return this.store.db.query<{ who: string }, [string, string]>("SELECT who FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND who NOT IN ('', '시스템') ORDER BY at DESC LIMIT 1").get(projectId, memberId)?.who;
  }
  private note(id: string): Note | null {
    return this.store.db.query<Note, [string]>("SELECT id, at, kind, title, body, who, member_id AS memberId FROM messages WHERE id = ? AND mine = 0").get(id);
  }
  /** 그 직원이 쓴 진행·알림·막힘·완료 글. 서버가 그 이름으로 남긴 글(who='시스템', 서버 글 코드)은 뺀다. */
  private notesOf(memberId: string, since: string): { id: string; at: string }[] {
    const project = this.store.getMember(memberId)?.projectId;
    return !project ? [] : this.store.db.query<{ id: string; at: string }, [string, string, string]>(`SELECT id, at FROM messages WHERE project_id = ? AND member_id = ? AND at >= ? AND mine = 0
      AND who <> '시스템' AND text_ref IS NULL AND kind IN ('진행','알림','막힘','완료') ORDER BY at, id`).all(project, memberId, since);
  }
  private withdrawn(deliveryId: string): boolean {
    return this.store.getDelivery(deliveryId)?.status === "failed" && this.store.getDeliveryRecovery(deliveryId)?.reason === "withdrawn";
  }

  // ---- 잔 단계 ----
  /**
   * 읽은 기록으로 구간마다 이 요청의 것으로 보는 끝을 정한다. 사람이 직접 친 글이나, 이 요청이 돌리지 않은 뒤 작업(앞 요청이 남긴 것)의 알림이 들어오면
   * 그 뒤가 어느 일의 것인지 가릴 수 없어 거기서 끊는다. 뒤 작업으로 이어 간 구간은 기록을 읽었을 때만 본다.
   */
  private settle(spans: readonly Span[]): void {
    const own = new Map<string, Set<string>>();
    for (const span of [...spans].sort((a, b) => a.from - b.from)) {
      const cursor = this.reads.get(span.run.runId)?.cursor;
      if (!cursor) continue;
      const mine = own.get(span.run.memberId) ?? new Set<string>();
      own.set(span.run.memberId, mine);
      const known = (id: string, at: number) => mine.has(id) || cursor.launched.some(one => one.id === id && one.at <= at);
      const other = cursor.inputs.find(one => !one.tasks?.every(ids => ids.some(id => known(id, one.at))));
      span.reach = Math.min(endOf(span) ?? Infinity, other ? other.at - 1 : Infinity);
      for (const one of cursor.launched) if (one.at <= span.reach) mine.add(one.id);
    }
  }
  /** 턴은 닫혔지만 뒤로 돌린 일이 끝나 스스로 이어서 하고 있다(기록이 방금까지 늘었다). */
  private going(span: Span, now: number): boolean {
    return span.tail?.to === null && span.reach === Infinity && now - (this.reads.get(span.run.runId)?.cursor?.reached ?? 0) < 60_000;
  }

  /** 구간마다 대화 기록을 읽어 둔다. 다 읽지 못했으면 false. */
  private async read(spans: readonly Span[], now: number): Promise<boolean> {
    const complete = await this.readAll(spans, now);
    this.settle(spans);
    return complete;
  }
  /** 최근 실행부터 읽고, 시간이 다 되면 남긴 채 false. */
  private async readAll(spans: readonly Span[], now: number): Promise<boolean> {
    const until = Date.now() + READ_BUDGET_MS;
    for (const span of [...spans].sort((a, b) => b.from - a.from)) {
      const known = this.reads.get(span.run.runId);
      if (known && covered(span, known)) { this.keep(span.run.runId, known); continue; }
      if (Date.now() > until) return false;
      const entry: Read = known ?? { cursor: null, done: null, busy: null };
      this.keep(span.run.runId, entry);
      // 여러 화면이 함께 물어도 한 자리를 두 번 읽어 더하지 않는다.
      while (entry.busy) await entry.busy;
      entry.busy = this.readOne(span, entry, now).finally(() => { entry.busy = null; });
      await entry.busy;
    }
    return true;
  }

  private async readOne(span: Span, entry: Read, now: number): Promise<void> {
    if (covered(span, entry)) return;
    const { run } = span, member = this.store.getMember(run.memberId), session = this.sessionOf(run), to = endOf(span);
    const log = member && session ? this.logOf(member, session) : null;
    const cursor = log ? await readSteps(log, span.from, to, entry.cursor, this.store.getDispatch(run.runId)?.bundleMarker ?? null) : null;
    if (cursor) entry.cursor = cursor;
    // 세션 번호를 아직 모르면 다 읽은 것이 아니다. 알게 되면 읽는다.
    entry.done = session && to !== null && now - to > SETTLE_MS ? to : null;
  }
  /**
   * 그 실행이 돈 세션. Codex 와 Gemini 는 첫 글을 넣은 뒤에야 번호가 정해져서 새 세션의 첫 실행에는 적혀 있지 않다. 같은 세대의 다음 실행,
   * 그 세대를 마친 지난 세션, 세대가 그대로면 직원의 지금 세션 차례로 찾는다. 기록은 그 실행의 시간만 읽으므로 그사이 다른 대화로 바뀌었어도 남의 일이 섞이지 않는다.
   */
  private sessionOf({ runId, memberId, createdAt, identity: { sessionId, sessionGeneration } }: ExecutionJournal): string | null {
    if (sessionId) return sessionId;
    const { db } = this.store;
    return db.query<{ id: string }, [string, number, string, string]>(`SELECT json_extract(terminal_identity_json, '$.sessionId') AS id FROM execution_journal
        WHERE member_id = ? AND generation = ? AND created_at >= ? AND run_id <> ? AND json_extract(terminal_identity_json, '$.sessionId') IS NOT NULL ORDER BY created_at, rowid LIMIT 1`).get(memberId, sessionGeneration, createdAt, runId)?.id
      ?? db.query<{ id: string }, [string, number]>("SELECT session_id AS id FROM member_session_history WHERE member_id = ? AND generation = ? AND session_id IS NOT NULL ORDER BY archived_at, rowid LIMIT 1").get(memberId, sessionGeneration)?.id
      ?? db.query<{ id: string }, [string, number]>("SELECT session_id AS id FROM members WHERE id = ? AND session_generation = ? AND session_id IS NOT NULL").get(memberId, sessionGeneration)?.id ?? null;
  }

  private keep(runId: string, entry: Read): void {
    this.reads.delete(runId);
    this.reads.set(runId, entry);
  }
  private trim(): void {
    for (const id of this.reads.keys()) {
      if (this.reads.size <= KEPT_RUNS) return;
      if (![...this.viewing].some(runs => runs.has(id))) this.reads.delete(id);
    }
  }

  /** 마디 사이에 한 일을 끼운다. 한 직원의 일은 그 직원의 글에서 끊고, 사이에 다른 마디가 없으면 이은 턴도 한 묶음이다. */
  private timeline(marks: readonly RequestStep[], { spans }: Gathered, now: number): { step: RequestStep; work?: Work }[] {
    const pieces: Work[] = [];
    for (const span of [...spans].sort((a, b) => a.from - b.from)) {
      const cursor = this.reads.get(span.run.runId)?.cursor;
      if (!cursor) continue;
      const last = span.reach;
      const rows = stepsOf(span, cursor).map((raw, n) => ({ run: span.run.runId, raw, n }));
      const cuts = marks.filter(mark => mark.memberId === span.run.memberId && ms(mark.at) > span.from && ms(mark.at) <= last).map(mark => ms(mark.at));
      const live = last === Infinity && (span.to === null || this.going(span, now));
      let from = span.from;
      for (const to of [...new Set(cuts), null]) {
        const inside = rows.filter(row => row.raw.at >= from && (to === null || row.raw.at < to));
        if (inside.length) pieces.push({ member: this.store.getMember(span.run.memberId), memberId: span.run.memberId, from: Math.max(from, inside[0]!.raw.at), to: to === null && live ? null : inside.at(-1)!.raw.at, rows: inside });
        if (to !== null) from = to;
      }
    }
    pieces.sort((a, b) => a.from - b.from);
    const pm = marks.length ? this.pmOf(marks) : null, out: { step: RequestStep; work?: Work }[] = [];
    const put = (work: Work) => {
      const before = out.at(-1);
      if (before?.work && before.work.memberId === work.memberId) { before.work.rows.push(...work.rows); before.work.to = work.to; return; }
      out.push({ work, step: { id: "", kind: "work", at: "" } });
    };
    let at = 0;
    for (const mark of marks) {
      while (at < pieces.length && pieces[at]!.from < ms(mark.at)) put(pieces[at++]!);
      out.push({ step: mark });
    }
    while (at < pieces.length) put(pieces[at++]!);
    for (const one of out) if (one.work) {
      const { work } = one, name = work.member?.name;
      one.step = { id: `work_${work.rows[0]!.run}_${work.rows[0]!.n}`, kind: "work", at: iso(work.rows[0]!.raw.at), memberId: work.memberId,
        ...(work.memberId === pm || work.member?.kind === "conductor" ? { pm: true as const } : name ? { memberName: name } : {}), count: rowsOf(work).length, until: work.to === null ? null : iso(work.to) };
    }
    return out;
  }
  private pmOf(marks: readonly RequestStep[]): string | null { return marks.find(mark => mark.pm)?.memberId ?? null; }

  /** 지금 이 일을 하는 직원. 팀장이 하고 있으면 PM 은 보이지 않는다. */
  private doing(request: OwnerRequest, { carried, spans }: Gathered, now: number): RequestDoing[] {
    if (request.closedAt) return [];
    const out: RequestDoing[] = [];
    for (const { run, pure } of carried) {
      const member = this.store.getMember(run.memberId), span = spans.find(one => one.run === run);
      const again = !!span && member?.status === "working" && this.going(span, now);
      if (!member || (run.phase === "ended" || run.phase === "interrupted") && !again || out.some(one => one.memberId === member.id)) continue;
      const own = pure && span?.reach === Infinity && (span.to === null || again);
      const said = own && member.nowAt && member.nowAt >= run.createdAt ? shown(member.now) : "";
      const cursor = own ? this.reads.get(run.runId)?.cursor : null, steps = cursor ? stepsOf(span!, cursor) : [], last = steps.at(-1);
      out.push({ memberId: member.id, memberName: member.name, ...(member.id === request.pmId ? { pm: true as const } : {}), since: run.startedAt ?? run.createdAt,
        ...(said ? { text: said } : {}), ...(last ? { last: rowOf({ run: run.runId, raw: last, n: steps.length - 1 }) } : {}) });
    }
    return out.some(one => !one.pm) ? out.filter(one => !one.pm) : out;
  }
}

/** 이 전달이 그 턴에 다른 일을 싣는가. 깨우지 않는 알림과, 어느 일에도 매이지 않은 서버의 알림은 일이 아니다. */
function works(store: Store, d: Delivery): boolean {
  if (!d.wake) return false;
  return d.kind !== "system" || !!supplementSource(d.text) || wokenTurns(store, d).length > 0 || isResumeText(d.text);
}
const endOf = (span: Span): number | null => span.tail ? span.tail.to : span.to;
/**
 * 이 구간에 한 일. 시각이 초까지만 있는 기록(Gemini)은 끝난 초에 다른 봉투가 들어왔으면 그 앞까지만 센다. 봉투 뒤에 있어 분명히 시작한 뒤의 일인데
 * 적힌 초가 시작보다 앞서면 시작한 때로 본다(받았다는 확인은 1초쯤 늦게 온다).
 */
function stepsOf({ run, from, reach }: Span, { steps, seconds }: StepCursor): RawStep[] {
  const inside = steps.filter(step => step.at <= reach);
  if (!seconds) return inside;
  const other = seconds.others.find(one => one.at <= reach && one.at + 1_000 > reach), started = ms(run.startedAt);
  return inside.slice(0, other?.steps).map(step => {
    const at = Math.max(step.at, from, started - step.at < START_LAG_MS ? started : 0);
    return at > step.at ? { ...step, at: Math.min(at, reach) } : step;
  });
}
/** 이 구간을 끝까지 읽어 두었는가. */
function covered(span: Span, read: Read): boolean {
  const to = endOf(span);
  return to !== null && read.done !== null && to <= read.done;
}

const ORDER: Partial<Record<RequestStep["kind"], number>> = { handed: 0, amended: 1, news: 2, blocked: 3, reported: 3, assigned: 4, started: 5, done: 9, dropped: 9 };
const byTime = (a: RequestStep, b: RequestStep): number => a.at < b.at ? -1 : a.at > b.at ? 1 : (ORDER[a.kind] ?? 2) - (ORDER[b.kind] ?? 2);

function rowOf({ run, raw, n }: Work["rows"][number], count = 1): RequestWorkStep {
  return { id: `${run}:${n}`, at: iso(raw.at), kind: raw.kind, ...(raw.text ? { text: shown(raw.text, WORK_TEXT_MAX) } : {}), ...(count > 1 ? { count } : {}) };
}
/** 보이는 줄. 설명 없이 잇따라 한 같은 갈래는 한 줄로 묶는다. */
function rowsOf(work: Work): RequestWorkStep[] {
  const out: RequestWorkStep[] = [];
  for (const row of work.rows) {
    const last = out.at(-1);
    if (last && !last.text && !row.raw.text && last.kind === row.raw.kind) last.count = (last.count ?? 1) + 1;
    else out.push(rowOf(row));
  }
  return out;
}
