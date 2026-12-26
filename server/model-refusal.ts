// 0.5.0: 지금 계정이 쓸 수 없는 모델을 한 곳에서 다룬다(본사 AI·PM·비서·팀장, Claude·Codex·Gemini 모두).
//
// 요금제를 내렸거나, 계정을 바꿨거나, 모델이 없어졌거나, 직급표에 옛 모델이 남아 있으면 CLI 가 첫 글부터 거절한다. 예전에는 영어 오류만 남고 글이 사라졌다.
// - 사람이 고르지 않은 모델(CLI 설정·서버가 고른 비서 기본): 띄우기 전에 그 계정의 목록에 없는 것이 확실하면 쓸 수 있는 모델로 띄운다(prepare).
//   확실하지 않아 그대로 띄웠다가 거절당하면 같은 글을 쓸 수 있는 모델로 한 번만 다시 한다(refused). 또 거절되면 멈추고 알린다.
// - 사람이 IAMCEO 에서 고른 모델(팀원의 모델, 직급표, 비서 설정): 바꾸지 않는다. 무엇으로 바꾸면 되는지 알리고 글을 보관했다가, 바꾸면 이어 보낸다.
// - 이미 일을 시작한 턴(글을 남김·도구를 씀)의 글은 되풀이하지 않는다.
// CLI 의 설정 파일과 명부의 고른 값은 고치지 않는다. 대신 쓰는 모델은 설정 표(model_refusals)에만 두고 띄울 때 넘긴다(Orchestrator.memberRun).
import type { Database } from "bun:sqlite";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { textRef, type ServerTextRef } from "../shared/server-text.ts";
import { CLI_PROVIDERS, type CliProvider, type Delivery, type Member } from "../shared/types.ts";
import { codexAccountModels, codexConfigModel } from "./codex-model.ts";
import type { ModelCatalogReader, ModelOption } from "./models.ts";
import { secretaryDefaultModel } from "./secretary-ai.ts";
import { saveSetting, settingObject } from "./secretary-carry.ts";
import { isPrepTurn } from "./secretary-turns.ts";
import type { Store } from "./store.ts";
import { isConfigHandoff } from "./usage-switch.ts";

const KEY = "model_refusals";
/** 거절당한 모델을 다시 써 보지 않는 시간. 계정이나 CLI 의 판이 바뀌면 바로 잊는다. */
const REMEMBER_MS = 24 * 3_600_000;
const TOLD_MAX = 60;
export const MODEL_REFUSED_NOTE = ERROR_CODES.last_error_model_refused.ko;
/** 전달에 딸린 기록(PM 요청·소식 묶음·확인 항목). 글을 다시 넣으면 새 전달로 옮긴다. */
const LINKED_TABLES = ["owner_digests", "owner_requests", "owner_request_links", "request_item_links"] as const;

interface Run { model: string | null; effort: string | null }
interface Sub extends Run {
  /** 이 대신 쓰기가 맞는 바탕(cli·정해진 모델·생각 깊이). 달라지면 쓰지 않는다. */
  base: string;
  /** 쓸 수 없던 모델. 이름을 모르면(CLI 의 기본) null. */
  wanted: string | null;
  epoch: string;
  why: "list" | "refused";
}
interface State {
  subs: Record<string, Sub>;
  refused: Partial<Record<CliProvider, Record<string, { at: number; epoch: string }>>>;
  /** 거절된 글을 한 번 다시 넣은 팀원(그 뒤 잘 끝난 턴이 없다). */
  retried: Record<string, number>;
  held: Record<string, { sign: string; at: number }>;
  told: string[];
}
type StateDb = { db: Database };
type Chosen = "member" | "rank" | null;

function readState(store: StateDb): State {
  const saved = settingObject(store as Store, KEY) as Partial<State>;
  return { subs: saved.subs ?? {}, refused: saved.refused ?? {}, retried: saved.retried ?? {}, held: saved.held ?? {}, told: Array.isArray(saved.told) ? saved.told : [] };
}

export interface ModelRefusalPort {
  readonly store: Store;
  readonly models: ModelCatalogReader;
  /** 설치된 Codex 의 판. 모르면 null. */
  codexVersion(): string | null;
  /** 대신 쓰기를 뺀, 팀원 지정·직급표가 정한 모델과 생각 깊이. */
  base(member: Member): Run;
  /** 그 CLI 의 계정·업데이트 세대. */
  epoch(cli: CliProvider): string;
  hold(delivery: Delivery): void;
  settle(member: Member): void;
  systemMessage(projectId: string, body: ServerTextRef, about: Member): void;
  noteMemberAlert(member: Member, text: ServerTextRef): void;
  reportStuck(member: Member, text: ServerTextRef): Promise<void>;
  pump(memberId: string): void;
}

/** 거절된 턴에서 아는 것. worked 는 CLI 기록에서 읽은 '일을 시작했는가'(모르면 null). */
export interface RefusedTurn { deliveries: readonly Delivery[]; startedAt: string | null; posted: boolean; tooled: boolean; worked: boolean | null }

export class ModelRefusals {
  private readonly store: Store;
  private state: State | null = null;
  /** 설정이 같아 보여도 다음 전달 전에 다시 열어야 하는 팀원(메모리). */
  private readonly relaunching = new Set<string>();

  constructor(private readonly port: ModelRefusalPort) { this.store = port.store; }

  private get data(): State { return this.state ??= readState(this.store); }
  private save(): void {
    const s = this.data;
    for (const rows of [s.subs, s.retried, s.held]) for (const id of Object.keys(rows)) if (!this.store.getMember(id)) delete rows[id];
    for (const cli of CLI_PROVIDERS) for (const name of Object.keys(s.refused[cli] ?? {})) if (!this.fresh(cli, s.refused[cli]![name]!)) delete s.refused[cli]![name];
    s.told = s.told.slice(-TOLD_MAX);
    saveSetting(this.store, KEY, s);
  }

  private fresh(cli: CliProvider, entry: { at: number; epoch: string }): boolean {
    return entry.epoch === this.port.epoch(cli) && Date.now() - entry.at < REMEMBER_MS;
  }
  private refusedNames(cli: CliProvider): Set<string> {
    const rows = this.data.refused[cli] ?? {};
    return new Set(Object.keys(rows).filter(name => this.fresh(cli, rows[name]!)));
  }
  private baseSign(member: Pick<Member, "cli">, base: Run): string { return JSON.stringify([member.cli, base.model, base.effort]); }

  /** 이 모델을 사람이(또는 PM 이 team_model 로) IAMCEO 에서 정했는가. 비서 기본처럼 서버가 고른 값은 아니다. */
  private chosen(member: Pick<Member, "kind" | "modelOverride" | "projectId">, base: Run): Chosen {
    if (base.model === null) return null;
    if (member.modelOverride == null) return "rank";
    if (member.kind !== "secretary") return "member";
    return this.store.getSecretaryMode(member.projectId).model === member.modelOverride ? "member" : null;
  }

  /** 띄울 모델과 생각 깊이. 대신 쓸 것이 없으면 준 값 그대로다. */
  apply<T extends Run>(member: Pick<Member, "id" | "kind" | "cli" | "modelOverride" | "projectId">, base: T): T {
    const sub = this.data.subs[member.id];
    if (!sub || sub.base !== this.baseSign(member, base) || this.chosen(member, base)) return base;
    return { ...base, model: sub.model, effort: sub.effort };
  }

  /** CLI 를 띄우기 바로 앞. 사람이 고르지 않은 모델을 지금 계정이 못 쓰는 것이 확실하면 대신 쓸 모델을 정한다. 띄울 값이 달라졌으면 true. */
  prepare(member: Member, cwd: string): boolean {
    this.relaunching.delete(member.id);
    const base = this.port.base(member), old = this.data.subs[member.id];
    const next = this.chosen(member, base) ? null : this.replacement(member, base, cwd, old);
    if (next === old || !next && !old) return false;
    if (next) this.data.subs[member.id] = next; else delete this.data.subs[member.id];
    this.save();
    if (next) this.announce(member, next);
    return true;
  }

  private replacement(member: Member, base: Run, cwd: string, old: Sub | undefined): Sub | null {
    const cli = member.cli, wanted = this.wantedModel(member, base), refused = this.refusedNames(cli), epoch = this.port.epoch(cli);
    const listed = cli === "codex" && wanted ? codexAccountModels({ home: this.port.models.codexHome, version: this.port.codexVersion(), cwd }) : null;
    const missing = !!listed && !listed.has(wanted!), denied = refused.has(wanted ?? "");
    const usable = (model: string | null) => !refused.has(model ?? "") && !(listed && model !== null && !listed.has(model));
    const same = !!old && old.base === this.baseSign(member, base) && old.wanted === wanted && old.epoch === epoch && usable(old.model);
    // 목록을 지금 믿을 수 없다고 앞의 판단을 뒤집지 않는다(뒤집으면 또 거절당한다). 목록에 그 모델이 돌아왔으면 그 모델로 연다.
    if (same && (missing || denied || !listed && old.why === "list")) return old;
    if (!missing && !denied) return null;
    const pick = this.pick(member, base, refused, listed);
    return pick && { ...pick, base: this.baseSign(member, base), wanted, epoch, why: denied ? "refused" : "list" };
  }

  /** 대신 쓰지 않으면 돌게 될 모델의 이름. CLI 의 기본이라 모르면 null. */
  private wantedModel(member: Pick<Member, "cli">, base: Run): string | null {
    return base.model ?? (member.cli === "codex" ? codexConfigModel(this.port.models.codexHome).model : null);
  }

  /** 쓸 수 있는 것 가운데 첫 모델: 비서는 비서 기본, 그 밖은 CLI 가 권하는 차례. Codex 는 계정의 목록이 있을 때만 고른다. */
  private pick(member: Pick<Member, "kind" | "cli">, base: Run, refused: ReadonlySet<string>, listed: ReadonlySet<string> | null = null): Run | null {
    const { cli } = member, list = this.port.models.read()[cli], wanted = this.wantedModel(member, base);
    const usable = cli === "codex" && list.source !== "cli" ? [] : list.models.filter(m => m.value !== wanted && !refused.has(m.value) && !(listed && !listed.has(m.value)));
    const effort = base.effort ?? (cli === "codex" ? codexConfigModel(this.port.models.codexHome).effort : null);
    const run = (model: ModelOption, fallback: string | null = null): Run => ({ model: model.value,
      effort: effort === null ? fallback : model.efforts.includes(effort) ? base.effort : fallback ?? model.defaultEffort ?? (model.efforts.includes("medium") ? "medium" : model.efforts[0] ?? null) });
    if (member.kind === "secretary") {
      const own = secretaryDefaultModel(cli, { ...list, models: usable }), found = usable.find(m => m.value === own.model);
      if (found) return run(found, own.effort);
      if (base.model !== null && !refused.has("")) return { model: null, effort: null };
    }
    // Claude 의 목록은 차례가 권하는 차례가 아니다. 어느 요금제나 받는 것부터 본다.
    const first = cli === "claude" ? ["sonnet", "opus", "haiku"].map(value => usable.find(m => m.value === value)).find(m => !!m) : usable[0];
    return first ? run(first) : null;
  }

  private label(cli: CliProvider, model: string): string { return this.port.models.read()[cli].models.find(m => m.value === model)?.label ?? model; }

  /** 바꿔 띄운 것은 같은 까닭마다 한 번만 알린다. */
  private announce(member: Member, sub: Sub): void {
    const key = JSON.stringify([member.cli, sub.wanted, sub.model]);
    if (this.data.told.includes(key)) return;
    this.data.told.push(key);
    this.save();
    const use = sub.model && this.label(member.cli, sub.model), model = sub.wanted && this.label(member.cli, sub.wanted);
    this.port.systemMessage(member.projectId, !use ? textRef("chat.model_replaced_cli", { model: model ?? "" }) : model ? textRef(JSON.parse(sub.base)[1] === null ? "chat.model_replaced" : "chat.model_replaced_own", { model, use }) : textRef("chat.model_replaced_default", { use }), member);
  }

  /** 거절당한 모델을 기억하고, 사람이 고르지 않았으면 다음에 쓸 모델을 정한다. 아침 브리핑처럼 글을 다시 넣지 않는 턴은 이것만 부른다. */
  learn(member: Member): { chosen: Chosen; next: Sub | null; used: string | null } {
    const { cli } = member, base = this.port.base(member), chosen = this.chosen(member, base), applied = this.store.getAppliedConfig(member.id);
    const used = (applied ? applied.model : base.model) ?? this.wantedModel(member, { ...base, model: null });
    (this.data.refused[cli] ??= {})[used ?? ""] = { at: Date.now(), epoch: this.port.epoch(cli) };
    const pick = chosen ? null : this.pick(member, base, this.refusedNames(cli));
    const next: Sub | null = pick && { ...pick, base: this.baseSign(member, base), wanted: this.wantedModel(member, base), epoch: this.port.epoch(cli), why: "refused" };
    if (next) { this.data.subs[member.id] = next; this.relaunching.add(member.id); }
    this.save();
    return { chosen, next, used };
  }

  /** 모델 거절로 끝난 턴. 처리했으면 true, 이미 답한 비서의 턴이면 false(답하지 않은 글만 다시 넣는 비서의 길로 간다). */
  async refused(member: Member, turn: RefusedTurn): Promise<boolean> {
    const again = !!this.data.retried[member.id], applied = this.store.getAppliedConfig(member.id);
    // 턴이 도는 사이 모델을 바꿔 두었다. 거절된 것은 앞의 모델이니 새 모델로 다시 해 본다.
    const outdated = !!applied && (applied.model ?? null) !== this.apply(member, this.port.base(member)).model;
    const { chosen, next, used } = this.learn(member);
    const said = turn.posted || !!turn.startedAt && !!this.store.db.query("SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND mine = 0 AND at >= ? LIMIT 1").get(member.projectId, member.id, turn.startedAt);
    // 비서는 IAMCEO 도구로만 일하므로 기록을 못 읽어도 시작했는지 안다. 그 밖은 모르면 시작한 것으로 보고 되풀이하지 않는다.
    const started = said || turn.tooled || (turn.worked ?? member.kind !== "secretary");
    if (started && member.kind === "secretary") { if (next) this.announce(member, next); return false; }
    if (started && next) {
      const text = textRef("chat.model_refused_midway", { name: member.name, use: next.model ? this.label(member.cli, next.model) : textRef("word.default_model") });
      this.port.settle(member);
      this.port.systemMessage(member.projectId, text, member);
      this.port.noteMemberAlert(member, text);
      if (member.kind === "worker") await this.port.reportStuck(member, text);
      return true;
    }
    const waiting = started ? [] : this.copies(member, turn.deliveries);
    if ((next || outdated) && !again) {
      this.data.retried[member.id] = Date.now();
      this.save();
      this.port.settle(member);
      if (next) this.announce(member, next);
      return true;
    }
    await this.stop(member, chosen, used, waiting);
    return true;
  }

  /** 거절된 턴에 실렸던 글을 새 전달로 다시 넣는다. 모델이 읽지 못한 글이라 두 번 하는 일이 없다. */
  private copies(member: Member, deliveries: readonly Delivery[]): Delivery[] {
    const again = deliveries.filter(d => !isPrepTurn(d) && !(d.kind === "system" && isConfigHandoff(d.text)) && (member.kind !== "secretary" || d.wake));
    return this.store.transaction(() => again.map(d => {
      const copy = this.store.enqueue({ projectId: d.projectId, memberId: member.id, kind: d.kind, wake: d.wake, urgent: d.urgent, text: d.text, refType: d.refType ?? null, refId: d.refId ?? null });
      for (const name of LINKED_TABLES) try { this.store.db.query(`UPDATE OR IGNORE ${name} SET delivery_id = ? WHERE delivery_id = ?`).run(copy.id, d.id); } catch { /* 그 표가 없는 DB */ }
      if (d.refType === "message" && d.refId) this.store.setMessageDelivery(d.refId, "queued");
      return copy;
    }));
  }

  private async stop(member: Member, chosen: Chosen, used: string | null, waiting: readonly Delivery[]): Promise<void> {
    this.data.held[member.id] = { sign: this.holdSign(member), at: Date.now() };
    this.save();
    for (const d of waiting) this.port.hold(d);
    this.store.patchMember(member.id, { status: "error", lastError: MODEL_REFUSED_NOTE });
    const { cli } = member, base = this.port.base(member), use = chosen && this.pick(member, base, this.refusedNames(cli))?.model;
    const values = { name: member.name, model: used ? this.label(cli, used) : textRef("word.default_model"), use: use ? this.label(cli, use) : textRef("word.other_model") };
    const text = chosen ? textRef(chosen === "rank" ? "chat.model_refused_rank" : "chat.model_refused_chosen", values)
      : member.kind === "secretary" ? textRef("chat.secretary_model_refused") : textRef("chat.model_refused_stopped", { name: member.name });
    this.port.systemMessage(member.projectId, text, member);
    this.port.noteMemberAlert(member, text);
    if (member.kind === "worker") await this.port.reportStuck(member, text);
  }

  /** 글을 보관하게 된 형편(모델·CLI·계정·CLI 설정). 하나라도 달라지면 다시 보내 본다. */
  private holdSign(member: Member): string {
    const base = this.port.base(member);
    return JSON.stringify([member.cli, base.model, this.wantedModel(member, base), this.port.epoch(member.cli)]);
  }

  /** 모델을 바꾸기를 기다리며 글을 보관하는 중인가. 형편이 달라졌으면 풀고 false 다. */
  holds(member: Member): boolean {
    const held = this.data.held[member.id];
    if (!held) return false;
    if (held.sign === this.holdSign(member)) return true;
    this.release(member.id);
    return false;
  }
  /** 보관을 풀고 처음부터 다시 해 본다(대표의 '다시 확인' 포함). */
  release(memberId: string): void {
    const member = this.store.getMember(memberId);
    if (!member || !this.data.held[memberId]) return;
    delete this.data.held[memberId]; delete this.data.retried[memberId]; delete this.data.subs[memberId]; delete this.data.refused[member.cli];
    this.save();
    this.relaunching.add(memberId);
    if (member.lastError === MODEL_REFUSED_NOTE) this.port.settle(member);
  }
  relaunch(memberId: string): boolean { return this.relaunching.has(memberId); }

  /** 턴이 잘 끝났다. 다음 거절은 다시 처음부터 센다. */
  succeeded(memberId: string): void {
    if (!this.data.retried[memberId]) return;
    delete this.data.retried[memberId];
    this.save();
  }

  /** 형편이 달라진 보관을 풀어 이어 보낸다(CLI 설정 파일을 고친 것처럼 알림이 오지 않는 바뀜). */
  tick(): void {
    for (const id of Object.keys(this.data.held)) { const member = this.store.getMember(id); if (member && !this.holds(member)) this.port.pump(id); }
  }
}

/** 점검표: CLI 마다 모델을 바꿔 쓰는 중이거나 모델 때문에 멈춘 팀원. 없으면 그 칸이 없다. */
export type ModelRefusalFacts = Partial<Record<CliProvider, { model: string | null; use: string | null; held: number }>>;
export function modelRefusalFacts(store: StateDb): ModelRefusalFacts {
  const state = readState(store), out: ModelRefusalFacts = {};
  const cliOf = (id: string) => store.db.query<{ cli: CliProvider }, [string]>("SELECT cli FROM members WHERE id = ?").get(id)?.cli;
  for (const [id, sub] of Object.entries(state.subs)) { const cli = cliOf(id); if (cli && JSON.parse(sub.base)[0] === cli) out[cli] ??= { model: sub.wanted, use: sub.model, held: 0 }; }
  for (const [id, held] of Object.entries(state.held)) {
    const cli = cliOf(id), [heldCli, , model] = JSON.parse(held.sign) as [CliProvider, string | null, string | null];
    if (cli && cli === heldCli) { const row = out[cli] ??= { model, use: null, held: 0 }; row.held += 1; }
  }
  return out;
}
