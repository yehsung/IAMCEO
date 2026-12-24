// 0.4.0: 비서가 먼저 거는 말의 바탕과 아침 브리핑(표 secretary_openers, server/db-v34.ts). 앱의 스위치는 project-flow.ts, AI 에게 주는 글은 opener-text.ts.
// - 틱(Openers.tick): 프로젝트마다 하루 한 번, 한 틱에 하나만. 서버가 사실을 고르고 비서가 한 턴에 말한다.
// - 브리핑은 늘 혼자 간다(keep): 다른 깨우는 글과 한 봉투면 거두고 다음 틱이 다시 넣는다. 보내기 바로 앞에서 사실을 다시 고른다.
// - 이 턴에는 말만 한다(talkOnly). 첫 비서 글이 브리핑이고(told), 말없이 끝나면 다시 부르지 않는다(turnEnded).
//
// 새 흐름을 부르지 않는다: 일하는 중인지·펌프는 만들 때 함수로 받는다(OpenersPort).
import type { Database } from "bun:sqlite";
import type { Decision, Delivery, Member, OwnerRequest, Project } from "../shared/types.ts";
import { isResumeText } from "./api-outage.ts";
import { newId } from "./db.ts";
import { withItemCounts } from "./flows/text-checks.ts";
import { briefingByDelivery, briefingOf, briefings, hasOpeners, type Briefing, type BriefingFacts, type BriefingState } from "./opener-consent.ts";
import { quietFor, unmerged, type SignalPort } from "./opener-signals.ts";
import { briefingText, said } from "./opener-text.ts";
import { flowOn, projectFlows, savedFlow, V040_READY } from "./project-flow.ts";
import { addDays, localAt, stampText, zonedToUtc } from "./schedule-time.ts";
import { secretaryBook } from "./secretary-book.ts";
import { turnDeliveries } from "./secretary-conversation.ts";
import type { Store } from "./store.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** 브리핑 시각에서 이보다 늦으면 거른다. 사실은 다음 브리핑에 그대로 들어간다. */
export const BRIEFING_LATE_MS = 4 * HOUR;
/** 지난 브리핑이 없거나 이보다 오래면 여기서부터 센다. */
const LOOK_BACK_MS = 72 * HOUR;
/** 남은 것이 그대로면 사흘에 한 번만 말한다. 앞 브리핑이 늦게 나갔어도 사흘째 아침에 걸리도록 여섯 시간 짧게 잡는다. */
const REPEAT_MS = 3 * DAY - 6 * HOUR;
/** 앞 틱과 이만큼 벌어졌으면 Mac 이 잤다. */
const SLEPT_MS = 5 * 60_000;
/** 받은 채 끝맺지 못한 줄을 정리하기까지. */
const SETTLE_MS = 5 * 60_000;
const SHOWN = 3;
/** 판을 올린 뒤 첫 기동에 지난 때를 걸렀다는 settings 줄. */
const READY_KEY = "openersReady";

export interface OpenersPort extends SignalPort {
  /** 기동 복구 중이거나 서버를 닫는 중이다. */
  paused(): boolean;
  /** 이 비서에게 지금 넣을 수 없다(사용 한도·인터넷 장애·직접 조작·보관 중). */
  held(member: Member): boolean;
  pump(memberId: string): Promise<void>;
}

/** 고른 사실과 그 글. */
export interface PickedBriefing { facts: BriefingFacts & { at: number }; text: string }

export class Openers {
  /** 시험이 바꾼다. */
  now: () => number = () => Date.now();
  zone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  private port: OpenersPort | null = null;
  /** 팀이 일할 수 있었던 때의 시작: 서버가 뜬 때, 또는 Mac 이 깬 때. 메모리에만 둔다(다시 뜨면 새로 세므로 늘 늦게 말하는 쪽으로 틀린다). */
  awakeSince = 0;
  private lastTick = 0;
  constructor(private readonly store: Store) {}

  /** 서버가 한 번 부른다. */
  connect(port: OpenersPort): void {
    this.port = port;
    projectFlows(this.store).onChange((projectId, before, after) => {
      if (after.briefing && (!before.briefing || before.briefingTime !== after.briefingTime)) this.skipPassed(projectId);
    });
  }

  private get db(): Database { return this.store.db; }
  private available(): boolean { return (V040_READY.briefing || V040_READY.suggestions) && hasOpeners(this.db); }

  // ---- 틱 ----
  tick(): void {
    const port = this.port;
    if (!port || port.paused() || !this.available()) return;
    const now = this.now();
    if (!this.awakeSince || now - this.lastTick > SLEPT_MS || now < this.lastTick) this.awakeSince = now;
    this.lastTick = now;
    this.firstRun();
    this.settleLeft(port, now);
    for (const project of this.store.listProjects()) {
      const secretary = this.speaker(project);
      if (!secretary) continue;
      try { if (this.idle(port, secretary) && this.brief(port, project, secretary, now)) return; }
      catch (e) { console.warn(`[opener] ${project.id}: 브리핑을 넣지 못했습니다:`, (e as Error).message); }
    }
  }

  /** 먼저 말을 걸 비서. 보관·실행 끔·비서 모드 끔·본사면 없다. */
  private speaker(project: Project): Member | null {
    return this.speaks(project) ? this.store.getSecretary(project.id) : null;
  }
  private speaks(project: Project): boolean { return !project.archived && project.runnerEnabled && !project.isHq && this.store.secretaryModeOn(project.id); }
  private idle(port: OpenersPort, secretary: Member): boolean {
    return !port.busy(secretary) && !["working", "waiting", "blocked", "error"].includes(secretary.status) && !this.store.listPending(secretary.id).some(d => d.wake) && !port.held(secretary);
  }

  /** 가장 가까운 지난(또는 지금) 브리핑 때와 그 날짜. 날마다 이 Mac 의 시간대로 셈하고 저장하지 않는다. */
  private dueOf(projectId: string, now: number): { at: number; key: string } {
    const zone = this.zone(), time = savedFlow(this.store, projectId).briefingTime, today = localAt(now, zone).date;
    // 서머타임으로 없어진 시각을 뒤로 민 것이 자정을 넘으면 어제 것도 아직일 수 있다.
    for (let back = 0; ; back--) {
      const key = addDays(today, back), at = zonedToUtc(key, time, zone);
      if (at <= now) return { at, key };
    }
  }

  /** 브리핑 하나. 전달을 넣었으면 참(이 틱은 끝이다). */
  private brief(port: OpenersPort, project: Project, secretary: Member, now: number): boolean {
    if (!flowOn(this.store, project.id, "briefing")) return false;
    const due = this.dueOf(project.id, now), row = this.row(project.id, due.key);
    if (row && row.state !== "waiting") return false;
    if (now - due.at > BRIEFING_LATE_MS) { this.save(project.id, due.key, "late", row?.facts ?? {}); return false; }
    const picked = briefingFacts(port, project.id, now, this.awakeSince, this.zone());
    if (!picked) { this.save(project.id, due.key, "empty", row?.facts ?? {}); return false; }
    this.store.transaction(() => {
      const delivery = this.store.enqueue({ projectId: project.id, memberId: secretary.id, kind: "news", wake: true, text: picked.text });
      this.save(project.id, due.key, "queued", { ...picked.facts, ...(row?.facts.tries ? { tries: row.facts.tries } : {}) }, delivery.id);
    });
    void port.pump(secretary.id).catch(e => console.warn(`[opener] ${project.id}: 브리핑을 보내지 못했습니다:`, (e as Error).message));
    return true;
  }

  /** 켜자마자 오지 않게, 이미 지난 때는 거른 것으로 적는다. 브리핑을 켜거나 시각을 바꿈, 비서 모드 켬, 보관 풂, 실행 켬, 판을 올린 뒤 첫 기동에 부른다. */
  skipPassed(projectId: string): void {
    if (!hasOpeners(this.db)) return;
    try {
      const project = this.store.getProject(projectId);
      if (!project || !this.speaks(project) || !flowOn(this.store, projectId, "briefing")) return;
      const { key } = this.dueOf(projectId, this.now()), row = this.row(projectId, key);
      if (!row || row.state === "waiting") this.save(projectId, key, "off", row?.facts ?? {});
    } catch (e) { console.warn(`[opener] ${projectId}: 지난 브리핑 때를 거르지 못했습니다:`, (e as Error).message); }
  }
  private firstRun(): void {
    if (!V040_READY.briefing || this.db.query("SELECT 1 FROM settings WHERE key = ?").get(READY_KEY)) return;
    this.store.transaction(() => {
      for (const project of this.store.listProjects()) this.skipPassed(project.id);
      this.db.query("INSERT OR IGNORE INTO settings (key, value) VALUES (?, 'true')").run(READY_KEY);
    });
  }

  /** 넣은 채 끝맺지 못한 줄: 전달이 사라졌으면(비서 모드를 끔) off, 받았는데 이어가기 없이 끝났으면 한 번 더. */
  private settleLeft(port: OpenersPort, now: number): void {
    for (const row of briefings(this.db, "state = 'queued'")) {
      const delivery = row.deliveryId ? this.store.getDelivery(row.deliveryId) : null;
      if (!delivery) { this.write(row, "off"); continue; }
      if (delivery.status === "failed") { this.write(row, "silent"); continue; }
      const secretary = this.store.getMember(delivery.memberId);
      if (delivery.status !== "delivered" || now >= row.updatedAt && now - row.updatedAt < SETTLE_MS) continue;
      if (!secretary || !port.busy(secretary) && !port.held(secretary) && !this.store.listPending(secretary.id).some(d => d.wake) && !turnDeliveries(this.store, secretary.id).length) this.cutShort(row);
    }
  }

  // ---- 표 ----
  private row(projectId: string, key: string): Briefing | null { return briefings(this.db, "project_id = ? AND key = ?", projectId, key)[0] ?? null; }
  private save(projectId: string, key: string, state: BriefingState, facts: BriefingFacts, deliveryId: string | null = null): void {
    const now = this.now();
    this.db.query(`INSERT INTO secretary_openers (id, project_id, kind, key, local_date, state, facts_json, delivery_id, created_at, updated_at) VALUES (?, ?, 'briefing', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, kind, key) DO UPDATE SET state = excluded.state, facts_json = excluded.facts_json, delivery_id = COALESCE(excluded.delivery_id, delivery_id), updated_at = excluded.updated_at`)
      .run(newId("op_"), projectId, key, key, state, JSON.stringify(facts), deliveryId, now, now);
  }
  private write(row: Briefing, state: BriefingState, facts: BriefingFacts = row.facts): void {
    this.db.query("UPDATE secretary_openers SET state = ?, facts_json = ?, updated_at = ? WHERE id = ?").run(state, JSON.stringify(facts), this.now(), row.id);
  }

  // ---- 봉투 ----
  /** 봉투에 실을 전달인가. 브리핑이 아니면 늘 참이다. 다른 깨우는 글과 함께면 거두고, 혼자면 사실을 다시 골라 고친다. */
  keep(delivery: Delivery, envelope: readonly Delivery[]): boolean {
    if (delivery.kind !== "news") return true;
    const row = briefingByDelivery(this.db, delivery.id), port = this.port;
    if (!row || row.state !== "queued" || !port) return true;
    // 이미 쓰기 시작했거나 들어갔는지 모르면 거두지 못한다. 전달 확인에 맡긴다.
    const drop = (state: BriefingState, note: string): boolean => this.store.transaction(() => {
      if (!this.store.withdrawQueued(delivery.id, note)) return true;
      this.write(row, state);
      return false;
    });
    if (envelope.some(d => d.wake && d.id !== delivery.id)) return drop("waiting", "다른 글이 먼저라 아침 브리핑은 뒤로 미뤘습니다");
    const now = this.now(), zone = this.zone(), time = savedFlow(this.store, row.projectId).briefingTime;
    if (now - zonedToUtc(row.key, time, zone) > BRIEFING_LATE_MS) return drop("late", "늦어서 아침 브리핑을 보내지 않았습니다");
    if (!flowOn(this.store, row.projectId, "briefing")) return drop("off", "아침 브리핑을 껐습니다");
    // 한 번 보내 본 글은 고칠 수 없다. 거두고 다음 틱이 새 전달로 넣는다.
    if (delivery.attempts > 0) return drop("waiting", "아침 브리핑을 새로 넣습니다");
    const picked = briefingFacts(port, row.projectId, now, this.awakeSince, zone);
    if (!picked) return drop("empty", "그 사이 알릴 것이 없어졌습니다");
    if (picked.text === delivery.text) return true;
    return this.store.transaction(() => {
      if (!this.store.rewriteQueuedText(delivery.id, picked.text)) return drop("waiting", "아침 브리핑을 새로 넣습니다");
      this.write(row, "queued", { ...picked.facts, ...(row.facts.tries ? { tries: row.facts.tries } : {}) });
      return true;
    });
  }

  // ---- 턴 ----
  /** 지금 이 비서의 턴이 브리핑을 전하는 차례인가. 실행 기록으로 보므로 서버만 다시 떠도 같다. */
  talkOnly(member: Pick<Member, "id" | "kind">): boolean {
    return member.kind === "secretary" && !!briefingOf(this.db, turnDeliveries(this.store, member.id));
  }
  /** 이 비서 글이 실릴 브리핑. deliveries 는 그 턴의 전달(모르면 도는 실행, 그것도 없으면 마지막 실행의 것). */
  turnBriefing(member: Pick<Member, "id" | "kind">, deliveries?: readonly Delivery[]): Briefing | null {
    if (member.kind !== "secretary" || !hasOpeners(this.db)) return null;
    const given = deliveries?.length ? deliveries : turnDeliveries(this.store, member.id);
    if (given.length) return briefingOf(this.db, given);
    const row = briefingOf(this.db, this.lastRun(member.id));
    return row?.state === "queued" ? row : null;
  }
  /** 이 글로 브리핑을 전했다. */
  told(row: Briefing, messageId: string): void {
    this.db.query("UPDATE secretary_openers SET state = 'sent', message_id = ?, updated_at = ? WHERE id = ?").run(messageId, this.now(), row.id);
  }
  /** 브리핑 턴이 끝났다. 말이 없었으면 silent 로 두고 다시 부르지 않는다. again 은 대표가 말해 멈춘 턴이다(비서가 쉬면 다시 넣는다). */
  turnEnded(member: Member, deliveries: readonly Delivery[] | undefined, again = false): void {
    const row = this.turnBriefing(member, deliveries);
    if (row && row.state === "queued") this.write(row, again ? "waiting" : "silent");
  }
  /** 브리핑 턴이 오류로 끝났다. 대표가 묻지 않은 말이라 사본도, 멈췄다는 알림도 없다. 브리핑 턴이 아니면 거짓. */
  turnFailed(member: Member, deliveries: readonly Delivery[] | undefined): boolean {
    const row = this.turnBriefing(member, deliveries);
    if (!row) return false;
    if (row.state === "queued") this.write(row, "silent");
    return true;
  }
  /** 다시 묶는 턴의 전달 가운데 브리핑인가(사본을 만들지 않는다). */
  isBriefing(deliveryId: string): boolean { return !!briefingByDelivery(this.db, deliveryId); }

  // ---- 끊긴 턴 ----
  /** 끊긴 브리핑 턴의 이어가기인가: 기다리는 깨우는 글이 모두 이어가기 글이고, 마지막에 받은 실행이 아직 말하지 못한 브리핑뿐이다. */
  resumes(member: Pick<Member, "id" | "kind">, pending: readonly Delivery[]): Briefing | null {
    if (!hasOpeners(this.db)) return null;
    const wake = pending.filter(d => d.wake);
    if (!wake.length || !wake.every(d => d.kind === "system" && isResumeText(d.text))) return null;
    const row = briefingOf(this.db, this.lastRun(member.id));
    return row && !row.messageId ? row : null;
  }
  /** 이어가기를 조용히 넣었다. 브리핑은 다음 틱이 새 사실로 다시 넣는다. */
  resumed(row: Briefing): void { if (row.state === "queued") this.cutShort(row); }
  /** 하루에 한 번만 다시 넣는다. */
  private cutShort(row: Briefing): void {
    const tries = row.facts.tries ?? 0;
    this.write(row, tries ? "silent" : "waiting", { ...row.facts, tries: tries + 1 });
  }
  /** 마지막에 받은 실행의 전달. 세션 세대를 가리지 않는다(계정·모델을 바꾸면 세대가 바뀔 수 있다). */
  private lastRun(memberId: string): Delivery[] {
    const run = this.db.query<{ ids: string }, [string]>(`SELECT e.delivery_ids_json AS ids FROM execution_journal e LEFT JOIN delivery_dispatches d ON d.id = e.run_id
      WHERE e.member_id = ? AND (e.input_received_at IS NOT NULL OR e.started_at IS NOT NULL OR d.transport_state = 'accepted') ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`).get(memberId);
    return run ? (JSON.parse(run.ids) as string[]).flatMap(id => this.store.getDelivery(id) ?? []) : [];
  }
}

const found = new WeakMap<Database, Openers>();
/** 이 저장소의 것(같은 DB 면 같은 것). */
export function openers(store: Store): Openers {
  let one = found.get(store.db);
  if (!one) { one = new Openers(store); found.set(store.db, one); }
  return one;
}

// ---- 사실 ----
/** 비서가 이 요청의 소식(since 뒤)을 대표에게 전한 때. 전하지 않았으면 null. */
export function toldAt(store: Store, secretaryId: string, request: Pick<OwnerRequest, "id" | "projectId">, since: string): string | null {
  // 요청이 이어진 비서 글. 소식이 하나일 때만 이어지므로 이것만으로는 모자란다.
  const linked = store.db.query<{ at: string | null }, [string, string, string, string]>("SELECT MIN(at) AS at FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND channel IS NULL AND request_id = ? AND at >= ?")
    .get(request.projectId, secretaryId, request.id, since)?.at ?? null;
  // 그 소식을 실은 턴에 비서가 대표 칸에 남긴 글. 턴 끝 글은 실행을 닫은 바로 뒤에 적힌다.
  const spoken = store.db.query<{ at: string | null }, [string, string, string, string]>(`SELECT MIN(m.at) AS at FROM owner_digest_items i JOIN owner_digests g ON g.id = i.digest_id AND g.state = 'sent' JOIN deliveries d ON d.id = g.delivery_id AND d.status = 'delivered'
    JOIN execution_journal e ON e.member_id = d.member_id AND instr(e.delivery_ids_json, '"' || d.id || '"') > 0
    JOIN messages m ON m.project_id = g.project_id AND m.member_id = ? AND m.mine = 0 AND m.channel IS NULL AND m.at >= e.created_at
      AND m.at < COALESCE((SELECT MIN(n.created_at) FROM execution_journal n WHERE n.member_id = e.member_id AND n.created_at > e.created_at), '9')
      AND (e.ended_at IS NULL OR julianday(m.at) <= julianday(e.ended_at) + 10.0 / 86400)
    WHERE i.request_id = ? AND i.created_at >= ? AND g.project_id = ?`).get(secretaryId, request.id, since, request.projectId)?.at ?? null;
  return linked && spoken ? (linked < spoken ? linked : spoken) : linked ?? spoken;
}
/** 대표가 이미 봤다: 비서가 전했고 그 뒤에 대표가 비서 칸에 글을 썼다(예약으로 들어온 글은 치지 않는다). 읽기만 한 것은 서버가 모른다. */
export function ownerSaw(store: Store, secretaryId: string, request: Pick<OwnerRequest, "id" | "projectId">, since: string): boolean {
  const told = toldAt(store, secretaryId, request, since), wrote = told ? store.lastOwnerChatAt(request.projectId, told) : null;
  return !!told && !!wrote && wrote > told;
}

const isOwners = (d: Decision): boolean => d.kind !== "usage_limit" && d.kind !== "tool_permission";
const first = <T>(items: readonly T[], write: (item: T) => string): string[] => items.slice(0, SHOWN).map(write);

/** 이 프로젝트의 브리핑에 넣을 것을 고른다. 말할 것이 없으면 null. */
export function briefingFacts(port: SignalPort, projectId: string, now: number, awakeSince: number, zone: string): PickedBriefing | null {
  const { store } = port, secretary = store.getSecretary(projectId);
  if (!secretary) return null;
  // 시계가 앞으로 갔다 돌아왔으면 앞날에 보낸 것으로 적힌 줄이 남는다. 없는 것으로 친다.
  const sent = briefings(store.db, "project_id = ? AND state = 'sent' ORDER BY key DESC LIMIT 400", projectId).filter(row => (row.facts.at ?? Infinity) <= now).sort((a, b) => b.facts.at! - a.facts.at!);
  const last = sent[0]?.facts, since = Math.max(last?.at ?? 0, now - LOOK_BACK_MS);
  const board = secretaryBook(store).list(projectId, 200), ms = (at: string | null) => Date.parse(at ?? "") || 0, title = (r: OwnerRequest) => said(r.summary);

  // 되돌리기가 끝나면 서버가 원래 요청도 끝낸다. 되돌린 일을 해냈다고 말하지 않는다.
  const reverted = new Set(store.db.query<{ id: string }, [string]>("SELECT reverts_request_id AS id FROM owner_requests WHERE project_id = ? AND reverts_request_id IS NOT NULL AND stage <> 'dropped'").all(projectId).map(r => r.id));
  const done = board.closed.filter(r => r.stage === "done" && ms(r.closedAt) > since && ms(r.closedAt) <= now && !reverted.has(r.id) && !ownerSaw(store, secretary.id, r, r.closedAt!))
    .sort((a, b) => ms(b.closedAt) - ms(a.closedAt));
  const stuck = board.open.flatMap(r => {
    if (r.stage === "blocked") return [{ r, id: `${r.id}:${r.stageAt}`, from: ms(r.stageAt), fresh: () => !ownerSaw(store, secretary.id, r, r.stageAt), why: `${r.closeNote ? ` — 까닭 ${said(r.closeNote)}` : ""} (${stampText(ms(r.stageAt), zone)}부터)` }];
    const quiet = quietFor(port, r, awakeSince, now);
    return quiet === null ? [] : [{ r, id: `${r.id}:quiet`, from: now - quiet, fresh: () => true, why: ` — ${Math.floor(quiet / HOUR)}시간째 소식 없음` }];
  }).sort((a, b) => a.from - b.from);
  const decisions = store.listOpenDecisions(projectId).filter(isOwners).map(d => {
    const rec = d.options.find(o => o.k === d.rec)?.label;
    return { id: d.id, line: `${said(d.title)}${d.items ? ` — 정할 것 ${d.items.length}가지` : rec ? ` — 추천 ${said(rec)}` : ""}` };
  });
  const decide = [...decisions, ...(decisions.length < SHOWN ? board.open.filter(r => unmerged(port, r, now)).map(r => ({ id: `${r.id}:unmerged`, line: `${title(r)} — 다 만들었고 아직 반영 안 함` })) : [])];

  const before = { blocked: new Set(last?.blocked), decide: new Set(last?.decide) }, left = stuck.length + decide.length > 0;
  if (!done.length && !stuck.some(s => !before.blocked.has(s.id) && s.fresh()) && !decide.some(d => !before.decide.has(d.id)) && !(left && last?.at && now - last.at >= REPEAT_MS)) return null;
  const introduce = !decide.length && !sent.some(row => row.facts.introduced);
  const text = briefingText({
    stamp: stampText(now, zone), introduce,
    done: first(done, r => {
      const { notDoneItems: missed = [], itemCounts, textDiffs } = withItemCounts(store, r), notes = [...(missed.length ? [`${itemCounts?.notDone ?? missed.length}가지는 못 함: ${said(missed[0]!.text)}${missed[0]!.note ? ` — ${said(missed[0]!.note)}` : ""}`] : []), ...(textDiffs ? [`준 글과 다른 곳 ${textDiffs}`] : [])];
      return `${title(r)}${notes.length ? `(${notes.join(", ")})` : ""}`;
    }), doneCount: done.length,
    blocked: first(stuck, s => `${title(s.r)}${s.why}`), blockedCount: stuck.length,
    decide: first(decide, d => d.line), decideCount: decide.length,
  });
  return { text, facts: { at: now, done: done.map(r => r.id), blocked: stuck.map(s => s.id), decide: decide.map(d => d.id), ...(introduce ? { introduced: true as const } : {}) } };
}
