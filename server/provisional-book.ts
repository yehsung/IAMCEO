// 0.4.0(S2): 답이 없는 결재를 추천안으로 먼저 하는 기록(decisions.provisional_json). 때를 재고 시작시키는 것은 flows/provisional.ts, 여기는 저장과 상태 바꾸기다.
//
// 대표의 승인이 아니다: 카드는 열린 채이고 answered_at 도 비어 있어 답을 근거로 삼는 길(findQuoteSource·team_merge·owner_text)은 이 일을 모른다.
// 막기(block): 시작 글을 줄에 넣기 전부터 대표가 추천안을 고를 때까지. 다른 답이거나 카드가 닫히면 그 글을 받은 팀장이 완료로 보고할 때까지다.
// 막기가 켜진 동안 그 작업본은 반영하지 못하고(flows/worktree-merge.ts), 그 팀장은 올리거나 배포하지 못한다(git-guard.ts).
//
// store.ts 가 이 파일을 부르므로 Store 는 타입으로만 쓴다.
import type { Database } from "bun:sqlite";
import { textRef } from "../shared/server-text.ts";
import type { Decision, Delivery, DecisionProvisional, FileKind, Member } from "../shared/types.ts";
import { flowOn, savedFlow } from "./project-flow.ts";
import { formatSystem, normalizeSpace, quotedInline } from "./delivery-text.ts";
import { riskyItem, takesRec } from "./decision-items.ts";
import { serverCards } from "./server-cards.ts";
import type { Store } from "./store.ts";

/** 저장하는 모양. 앱에는 DecisionProvisional 의 칸만 싣는다. */
export interface ProvisionalRecord extends DecisionProvisional {
  worktreeId: string;
  block?: true;
  /** 시작 글과, 바로잡거나 멈추라고 보낸 글. */
  startId?: string;
  noticeId?: string;
  /** 시작할 때 작업본의 커밋. 다른 답이 오면 이 뒤의 커밋에서 되돌릴 것을 고른다. */
  base?: string;
  /** 시작한 뒤의 항목(목록 결재)과 답을 이미 알린 항목. 보통 결재는 항목 하나("")로 본다. */
  started?: string[];
  right?: string[];
  wrong?: string[];
  /** 되돌려 바로잡을 일이 남아 있다. */
  redo?: true;
  /** 먼저 한 일을 완료로 보고했다. */
  finished?: true;
}
const PUBLIC = ["state", "choice", "itemIds", "undo", "startsAt", "startedAt"] as const;

function parse(raw: unknown): ProvisionalRecord | null {
  if (typeof raw !== "string" || !raw) return null;
  try { const value = JSON.parse(raw) as ProvisionalRecord; return value && typeof value.state === "string" ? value : null; } catch { return null; }
}
export function provisionalField(raw: unknown): { provisional?: DecisionProvisional } {
  const saved = parse(raw);
  return saved ? { provisional: Object.fromEntries(PUBLIC.filter(key => saved[key] !== undefined).map(key => [key, saved[key]])) as unknown as DecisionProvisional } : {};
}

/** ask 의 두 칸. */
export interface ProvisionalAsk { reversible?: boolean; undo?: string }
export const UNDO_MAX = 200;

/** 대표의 답이 먼저 한 일에 뜻하는 것. head·tail 은 답 글의 앞뒤에 붙인다. */
export interface ProvisionalAnswer { head: string; tail: string; /** 틀린 일을 하고 있다: 하던 턴에 끼울 만하다. */ urgent: boolean }

/** 막기를 실제로 켜고 끄는 일과 펌프. flows/provisional.ts 가 넣는다. */
export interface ProvisionalHooks {
  /** 이 팀장의 명령 막기가 만들어져 있는가. */
  guardReady(member: Member): boolean;
  /** 명령 막기 설정을 고친다. 켜지 못하면 던진다. */
  guard(memberId: string, decisionId: string | null): void;
  started(decisionId: string): void;
  pump(memberId: string): void;
}

/** 그림·시안으로 볼 자료. */
const VISUAL: ReadonlySet<FileKind> = new Set(["artifact", "image", "pdf", "video"]);

export class ProvisionalBook {
  hooks: ProvisionalHooks | null = null;
  /** 명령 막기를 맞추지 못한 팀장. 다음 점검이 다시 한다. */
  readonly stale = new Set<string>();
  private columns?: boolean;
  constructor(private readonly store: Store) {}

  private get ready(): boolean {
    return this.columns ??= !!this.store.db.query("SELECT 1 FROM pragma_table_info('decisions') WHERE name = 'provisional_json'").get();
  }
  read(id: string): ProvisionalRecord | null {
    return this.ready ? parse(this.store.db.query<{ p: string | null }, [string]>("SELECT provisional_json p FROM decisions WHERE id = ?").get(id)?.p) : null;
  }
  /** 적고 화면에 알린다. 카드의 판(updatedAt)은 올리지 않는다: 올리면 대표가 고르던 답이 '카드가 바뀌었어요'로 막힌다. */
  write(id: string, next: ProvisionalRecord | null): void {
    this.store.transaction(() => {
      const before = this.read(id);
      this.store.db.query("UPDATE decisions SET provisional_json = ? WHERE id = ?").run(next ? JSON.stringify(next) : null, id);
      const memberId = !!before?.block !== !!next?.block ? this.store.getDecision(id)?.memberId : null;
      if (memberId) this.store.afterCommit(() => this.syncGuard(memberId));
      this.store.refreshDecision(id);
    });
  }
  private syncGuard(memberId: string): void {
    try { this.hooks?.guard(memberId, this.blockOf(memberId)); this.stale.delete(memberId); }
    catch (e) { this.stale.add(memberId); console.warn(`[provisional] ${memberId}: 명령 막기를 맞추지 못했습니다. 다음 점검에서 다시 합니다:`, (e as Error).message); }
  }

  private rows(where: string, ...args: string[]): { id: string; status: Decision["status"]; record: ProvisionalRecord }[] {
    if (!this.ready) return [];
    return this.store.db.query<{ id: string; status: Decision["status"]; p: string }, string[]>(`SELECT id, status, provisional_json p FROM decisions WHERE ${where} AND provisional_json IS NOT NULL ORDER BY created_at, rowid`).all(...args)
      .flatMap(r => { const record = parse(r.p); return record ? [{ id: r.id, status: r.status, record }] : []; });
  }
  /** 답을 기다리는 카드 가운데 먼저 하는 것(모든 프로젝트). */
  open(): { id: string; status: Decision["status"]; record: ProvisionalRecord }[] { return this.rows("project_id IN (SELECT id FROM projects) AND status = 'open'"); }
  /** 이 팀장의 막기를 켜 둔 결재. */
  blockOf(memberId: string): string | null { return this.rows("member_id = ?", memberId).find(r => r.record.block)?.id ?? null; }
  /** 이 작업본의 반영을 막는 결재. */
  blockOn(projectId: string, worktreeId: string): { id: string; status: Decision["status"] } | null {
    return this.rows("project_id = ?", projectId).find(r => r.record.block && r.record.worktreeId === worktreeId) ?? null;
  }

  // ---- 카드를 올릴 때 ----
  /** ask 가 카드를 만든 거래 안에서 부른다. 도구 답에 붙일 말을 돌려준다(표시하지 않았거나 꺼진 프로젝트면 빈 글). */
  offer(member: Member, decision: Decision, ask: ProvisionalAsk, now = Date.now()): string {
    if ((!ask.reversible && !ask.undo) || !flowOn(this.store, member.projectId, "provisional")) return "";
    const undo = normalizeSpace(ask.undo ?? "");
    const eligible = decision.items?.filter(item => takesRec(item) && normalizeSpace(item.recReason) && !riskyItem(item));
    const why = this.memberRefusal(member, decision)
      ?? (!ask.reversible || !undo || Array.from(undo).length > UNDO_MAX ? `reversible: true 와 undo(되돌리는 방법, ${UNDO_MAX}자까지)를 함께 적어야 합니다` : null)
      ?? (serverCards(this.store).has(decision.id) || decision.kind ? "서버가 만든 카드입니다" : null)
      ?? this.cardRefusal(decision, eligible?.length ?? null);
    if (why) return ` 추천안으로 먼저 진행하는 카드로는 올리지 않았습니다(${why}). 답을 기다리세요.`;
    const wait = savedFlow(this.store, member.projectId).provisionalWaitMinutes;
    const itemIds = eligible?.map(item => item.id);
    this.write(decision.id, { state: "waiting", choice: decision.items ? "" : decision.rec!, ...(itemIds ? { itemIds } : {}), undo, startsAt: new Date(now + wait * 60_000).toISOString(), worktreeId: this.store.getWorktreeForMember(member.id)!.id });
    return ` ${wait}분 안에 답이 없으면 추천안으로 먼저 시작하라는 글을 서버가 보냅니다${itemIds && itemIds.length < decision.items!.length ? `(항목 ${itemIds.join(", ")}만)` : ""}. 그 글이 오기 전에는 시작하지 마세요.`;
  }

  /** 그 팀장이 먼저 해도 되는 처지인가(시작할 때도 다시 본다). 안 되면 까닭. */
  memberRefusal(member: Member, decision: Pick<Decision, "id" | "replaces">): string | null {
    const own = this.store.getWorktreeForMember(member.id);
    if (member.kind !== "worker" || member.origin === "manual" || own?.state !== "active") return "자기 작업본에서 일하는 팀장만 할 수 있습니다";
    if (member.cli !== "claude" && member.cli !== "gemini") return "Claude 나 Gemini 팀장만 할 수 있습니다";
    // 이 카드가 대신하는, 아직 시작하지 않은 앞 카드는 곧 닫힌다.
    const other = this.rows("member_id = ?", member.id).find(r => r.id !== decision.id && (r.record.block || (r.status === "open" && r.record.state === "waiting" && r.id !== decision.replaces)));
    if (other) return `결재 #${other.id} 가 먼저 진행 중입니다. 한 번에 하나만 합니다`;
    return this.hooks?.guardReady(member) ? null : "올리기·배포를 막는 장치가 이 세션에 없습니다";
  }
  private cardRefusal(d: Decision, eligible: number | null): string | null {
    const file = d.fileId ? this.store.getFile(d.fileId) : null;
    if (d.images.length || (file && VISUAL.has(file.kind))) return "그림·시안은 대표가 보고 고릅니다";
    if (eligible !== null) return eligible ? null : "먼저 해도 되는 항목이 없습니다. 되돌릴 수 없거나 추천에 메모가 필요한 항목은 뺍니다";
    const rec = d.options.find(o => o.k === d.rec);
    if (!rec || !(rec.desc?.trim() || d.detail.trim())) return "추천안과 그 까닭이 있어야 합니다";
    if (rec.needsNote) return "추천 선택지에 대표의 메모가 필요합니다";
    return riskyItem({ title: d.title, desc: d.detail, options: d.options }) ? "배포·삭제·돈·공개처럼 되돌리기 어려운 말이 카드에 있습니다" : null;
  }

  // ---- 시작 ----
  /** 막기를 켜고 시작 글을 줄에 넣는다. 카드가 그사이 답을 받았거나 할 수 없게 됐으면 넣지 않고 까닭을 돌려준다. */
  start(id: string): string | null {
    const guarded: string[] = [];
    try {
      return this.store.transaction(() => {
        const d = this.store.getDecision(id), p = this.read(id);
        if (d?.status !== "open" || !p || (p.state !== "waiting" && p.state !== "held") || p.startId) return "이미 정해졌거나 시작한 결재입니다";
        const member = d.memberId ? this.store.getMember(d.memberId) : null;
        const why = member ? this.memberRefusal(member, d) : "물은 팀장이 없습니다";
        if (why) { this.write(id, { ...p, state: "held" }); return why; }
        this.hooks!.guard(member!.id, id);
        guarded.push(member!.id);
        const delivery = this.store.enqueue({ projectId: d.projectId, memberId: member!.id, kind: "system", wake: true, text: startText(d, p) });
        this.write(id, { ...p, state: "waiting", block: true, startId: delivery.id });
        this.store.afterCommit(() => this.hooks?.pump(member!.id));
        return null;
      });
    } catch (e) {
      console.warn(`[provisional] ${id}: 추천안으로 시작하지 못해 답을 기다립니다:`, (e as Error).message);
      const p = this.read(id);
      if (p?.state === "waiting") this.write(id, { ...p, state: "held" });
      for (const memberId of guarded) this.syncGuard(memberId);
      return "명령 막기를 켜지 못했습니다";
    }
  }

  /** 전달이 실제로 들어갔다(Store.setDeliveryStatus). 시작 글이면 이때부터 하는 중이다. */
  received(delivery: Pick<Delivery, "id" | "kind" | "wake" | "memberId">): void {
    if (delivery.kind !== "system" || !delivery.wake) return;
    const row = this.rows("member_id = ? AND status = 'open'", delivery.memberId).find(r => r.record.startId === delivery.id && r.record.state === "waiting");
    if (!row) return;
    this.write(row.id, { ...row.record, state: "running", startedAt: new Date().toISOString(), started: row.record.itemIds ?? [""] });
    // 이 칸을 모르는 앱도 알 수 있게 카드 글에 한 번 적고, 판은 이때만 올린다.
    this.store.db.query("UPDATE decisions SET detail = detail || ? WHERE id = ?").run(this.detailTail(row.id), row.id);
    this.store.touchDecision(row.id);
    this.store.afterCommit(() => this.hooks?.started(row.id));
  }
  /** 먼저 하고 있는 카드의 글 끝에 붙는 줄(목록 결재는 답이 올 때마다 본문을 다시 쓴다). 아니면 빈 글. */
  detailTail(id: string): string {
    const p = this.read(id);
    return p?.startedAt && (p.state === "running" || p.state === "done") ? `\n\n${this.store.renderText(textRef("card.provisional_started"))}` : "";
  }
  setBase(id: string, base: string): void { const p = this.read(id); if (p && !p.base) this.write(id, { ...p, base }); }

  /** 아직 넣지 않은 시작 글을 거둔다. 이미 넣는 중이면 false. */
  private withdrawStart(p: ProvisionalRecord): boolean {
    const d = p.startId ? this.store.getDelivery(p.startId) : null;
    return !d || d.status === "failed" || this.store.cancelPendingDelivery(d.id);
  }
  /** 시작하기 전이면 시작 글을 거두고 막기를 풀어 next 로 둔다. 이미 들어가는 중이면 시작한 것으로 보고 false. */
  private backOut(id: string, p: ProvisionalRecord, next: ProvisionalRecord | null): boolean {
    if (p.startedAt) return false;
    if (this.withdrawStart(p)) { this.write(id, next); return true; }
    this.write(id, { ...p, state: "running", startedAt: new Date().toISOString(), started: p.itemIds ?? [""] });
    return false;
  }

  /** 대표가 기다리라고 했다. 이미 시작했으면 false. */
  hold(id: string): boolean {
    return this.store.transaction(() => {
      const p = this.read(id)!;
      if (p.startedAt || p.state === "ended") return false;
      const { block, startId, ...rest } = p;
      // 넣는 중이라 거두지 못하면 아무것도 바꾸지 않는다: 들어간 것이 확인되면 하는 중이 된다.
      if (!this.withdrawStart(p)) return false;
      this.write(id, { ...rest, state: "held" });
      return true;
    });
  }

  // ---- 답과 닫힘(그 거래 안에서 부른다) ----
  /** 결재에 답이 왔다(일부만 답한 목록 결재, 바꾼 답 포함). 먼저 한 일이 없으면 null: 보통 답이다. */
  answered(d: Decision): ProvisionalAnswer | null {
    const seen = this.read(d.id);
    if (!seen) return null;
    if (!seen.startedAt) {
      // 일부만 답했으면 그 항목만 뺀다. 시작 글을 이미 넣었으면 거두고, 남은 항목으로 다음 점검이 다시 넣는다.
      const { block, startId, ...rest } = seen, left = d.status === "open" ? seen.itemIds?.filter(k => !d.items?.find(i => i.id === k)?.answer) : [];
      if (this.backOut(d.id, seen, left?.length ? { ...rest, itemIds: left } : null)) return null;
    }
    const p = this.read(d.id)!, was = p.state, started = p.started ?? [""];
    const itemOf = (k: string) => d.items?.find(i => i.id === k);
    const isOpen = (k: string) => d.status === "open" && !itemOf(k)?.answer;
    const isRight = (k: string) => d.items ? !!itemOf(k)?.answer && itemOf(k)!.answer!.choice === itemOf(k)!.rec : d.choice === p.choice;
    const left = started.filter(isOpen), right = started.filter(k => !isOpen(k) && isRight(k)), wrong = started.filter(k => !isOpen(k) && !isRight(k));
    const newRight = right.filter(k => !p.right?.includes(k)), newWrong = wrong.filter(k => !p.wrong?.includes(k));
    const redo = !!p.redo || newWrong.length > 0;
    const { redo: _redo, block: _block, ...rest } = p;
    const state = left.length ? (p.finished ? "done" as const : "running" as const) : redo ? "changed" as const : "confirmed" as const;
    this.write(d.id, { ...rest, ...(d.items ? { itemIds: left.length ? left : started } : {}), right, wrong, state, ...(redo ? { redo: true as const } : {}), ...(left.length || redo ? { block: true as const } : {}) });
    if (!newRight.length && !newWrong.length) return null;
    const names = (keys: string[]) => d.items ? `항목 ${keys.join(", ")}` : `추천안("${quotedInline(d.options.find(o => o.k === p.choice)?.label ?? p.choice)}")`;
    // 대표가 다른 답을 골랐다가 추천안으로 돌아왔다. 이미 되돌렸을 수 있다.
    const back = newRight.filter(k => p.wrong?.includes(k)), confirmed = newRight.filter(k => !back.includes(k));
    const lifted = !left.length && !redo ? " 반영·올리기를 막던 것도 풀렸습니다. 남은 일을 마치고 지금까지처럼 보고하세요." : "";
    return {
      head: newWrong.length ? `[대표 답 바꿈 '${quotedInline(d.title)}'] 대표가 답하기 전에 먼저 하던 ${names(newWrong)}은 대표의 답과 다릅니다. 그 일은 멈추고 다음 답을 따르세요.\n` : "",
      tail: [
        ...(confirmed.length ? [`먼저 진행한 추천안이 확정됐습니다(${names(confirmed)}). 처음부터 다시 하지 말고 이어 가세요.${lifted}`] : []),
        ...(back.length ? [`${names(back)}이 다시 대표의 답이 됐습니다. 이미 되돌린 것이 있으면 다시 넣고, 마치면 완료로 보고하세요.`] : []),
        ...(newWrong.length ? [fixText(p)] : []),
      ].map(line => `\n${line}`).join(""),
      urgent: newWrong.length > 0 && was === "running",
    };
  }
  /** 바로잡거나 멈추라는 글을 줄에 넣었다. 이 글이 들어간 뒤의 완료 보고만 막기를 푼다. */
  noticed(id: string, deliveryId: string): void {
    const p = this.read(id);
    if (p?.block && (p.redo || p.state === "ended")) this.write(id, { ...p, noticeId: deliveryId });
  }

  /** 전하지 못한 답이 거둬져 카드(또는 그 항목)가 다시 열렸다. 다시 답을 기다리므로 막기도 돌아온다. */
  reopened(d: Decision): void {
    const p = this.read(d.id);
    if (!p?.startedAt || p.state === "ended") return;
    const answered = (k: string) => !!d.items?.find(i => i.id === k)?.answer;
    const started = p.started ?? [""], left = started.filter(k => !answered(k)), wrong = (p.wrong ?? []).filter(answered);
    if (!left.length) return;
    const { redo, ...rest } = p;
    this.write(d.id, { ...rest, state: p.finished ? "done" : "running", ...(d.items ? { itemIds: left } : {}), right: (p.right ?? []).filter(answered), wrong, ...(redo && wrong.length ? { redo } : {}), block: true });
  }

  /** 답 없이 카드가 닫혔다(ask_close·대체·취소). 하던 일을 멈추게 한다. gone: 그 팀장이 팀에서 빠지는 중이라 받을 이가 없다. */
  closed(d: Decision, gone = false): void { this.end(d.id, gone ? null : `결재 #${d.id} '${quotedInline(d.title)}' 카드가 ${d.closeKind === "decided" ? "대표가 다른 곳에서 정한 것으로" : "답 없이"} 닫혔습니다${d.closeReason ? `(까닭: ${quotedInline(normalizeSpace(d.closeReason))})` : ""}.`); }
  /** 멈춘다. notice 를 주면 팀장에게 알린다. release: 막을 작업본이 없다. */
  end(id: string, notice: string | null, release = false): void {
    this.store.transaction(() => {
      const d = this.store.getDecision(id), seen = this.read(id);
      if (!d || !seen || ["confirmed", "changed", "ended"].includes(seen.state)) return;
      const { block, startId, ...rest } = seen;
      if (this.backOut(id, seen, { ...rest, state: "ended" })) return;
      const p = this.read(id)!, member = d.memberId ? this.store.getMember(d.memberId) : null;
      const { block: _, ...kept } = p;
      this.write(id, { ...kept, state: "ended", ...(release ? {} : { block: true as const }) });
      if (!notice || release || !member) return;
      const delivery = this.store.enqueue({ projectId: d.projectId, memberId: member.id, kind: "system", wake: true,
        text: formatSystem(`${notice} 추천안으로 먼저 하던 일을 멈추세요. 어디까지 했고 어느 커밋인지 정리해 post 의 완료로 보고하고, 남길지 되돌릴지는 총괄의 말을 따르세요. 보고할 때까지 반영·올리기·배포는 막혀 있습니다.`) });
      this.noticed(id, delivery.id);
      this.store.afterCommit(() => this.hooks?.pump(member.id));
    });
  }

  // ---- 보고 ----
  /** 팀장이 완료를 보고했다. 총괄에게 가는 보고 끝에 붙일 줄을 돌려준다. */
  reported(memberId: string): string[] {
    const lines: string[] = [];
    for (const { id, record: p } of this.rows("member_id = ?", memberId)) {
      if (!p.block || !p.startedAt) continue;
      // 바로잡으라는 글이 들어가기 전의 완료는 앞 일의 보고다.
      const notice = p.noticeId ? this.store.getDelivery(p.noticeId) : null, told = !p.noticeId || !notice || notice.status === "delivered";
      if (p.state === "changed" || p.state === "ended") {
        if (!told) continue;
        const { block, redo, ...rest } = p;
        this.write(id, rest);
        lines.push(p.state === "changed" ? `결재 #${id} 의 답에 맞춰 바로잡은 일입니다. 반영을 막던 것을 풀었습니다.` : `닫힌 결재 #${id} 의 추천안으로 먼저 한 일입니다. 남길지 되돌릴지 정해 이 팀장에게 알리세요. 반영을 막던 것은 풀었습니다.`);
        continue;
      }
      const { redo, ...rest } = p, next: ProvisionalRecord = { ...rest, state: "done", finished: true, ...(redo && !told ? { redo } : {}) };
      if (p.state !== "done" || redo !== next.redo) this.write(id, next);
      lines.push(`결재 #${id} 의 추천안으로 먼저 한 일이고 대표의 답은 아직입니다. 답이 올 때까지 이 작업본은 반영할 수 없습니다.`);
    }
    return lines.map(line => `[서버 확인] ${line}`);
  }
}

function startText(d: Decision, p: ProvisionalRecord): string {
  const items = p.itemIds?.flatMap(id => { const item = d.items?.find(i => i.id === id); return item ? [`- ${item.id}. '${quotedInline(item.title)}' → "${quotedInline(item.options.find(o => o.k === item.rec)?.label ?? item.rec)}"`] : []; });
  const rec = d.options.find(o => o.k === p.choice);
  return formatSystem([
    `결재 #${d.id} '${quotedInline(d.title)}' 에 아직 답이 없습니다. 추천안으로 먼저 진행하세요. 대표의 승인이 아닙니다.`,
    ...(items ? ["먼저 할 항목은 아래뿐이고, 나머지는 답을 기다립니다.", ...items] : [`추천안: "${quotedInline(rec?.label ?? p.choice)}"${rec?.desc ? ` (${quotedInline(rec.desc)})` : ""}`]),
    "네 브랜치 안의 코드만 바꾸고, 올리기(push)·배포·반영 요청은 하지 마세요. 서버가 막아 둡니다.",
    "커밋하지 않은 다른 일이 있으면 먼저 커밋하세요. 이 일의 커밋은 다른 일과 섞지 마세요. 대표가 다른 답을 고르면 이 일의 커밋만 되돌립니다.",
    "마치면 post 의 완료로 보고하고, 대표가 정한 일처럼 쓰지 마세요.",
  ].join("\n"));
}
function fixText(p: ProvisionalRecord): string {
  return [
    p.base ? `먼저 하던 일의 기준점은 커밋 ${p.base.slice(0, 12)} 입니다. 그 뒤의 커밋 가운데 이 결재의 일로 만든 것만 git revert 로 되돌리세요.`
      : `먼저 하던 일은 ${p.startedAt} 에 시작했습니다. 그 뒤의 커밋 가운데 이 결재의 일로 만든 것만 git revert 로 되돌리세요.`,
    "git reset 이나 기록을 지우는 명령은 쓰지 않습니다. 커밋하지 않은 변경은 다른 일의 것이 섞이지 않았는지 보고 되돌리세요.",
    `네가 적은 되돌리는 방법: ${quotedInline(p.undo)}`,
    "새 답의 일을 마치고 post 의 완료로 보고할 때까지 반영·올리기·배포는 막혀 있습니다.",
    "추천안을 전제로 올린 결재가 있으면 ask_close 로 닫으세요.",
  ].join(" ");
}

const books = new WeakMap<Database, ProvisionalBook>();
/** 이 저장소의 기록(같은 DB 면 같은 것). */
export function provisionalBook(store: Store): ProvisionalBook {
  let found = books.get(store.db);
  if (!found) { found = new ProvisionalBook(store); books.set(store.db, found); }
  return found;
}
