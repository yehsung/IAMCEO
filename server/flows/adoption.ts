// 0.4.0 비서와 일하기로 옮기는 일의 '때'. 옮기는 일 자체(거래 하나)는 secretary-adopt.ts, 이어 답하기의 판정은 secretary-carry.ts 가 한다.
// 서버가 떠 있는 동안 전환을 부르는 자리(보관함에서 꺼냄, 대표 글, 30초 점검, 새 프로젝트)와, 전환 뒤에 떠 있는 서버의 기억을 맞추는 일이 여기 있다.
// 문지기(SECRETARY_ALWAYS)가 꺼져 있으면 어느 자리도 아무 일을 하지 않는다.
import type { CliProvider, Delivery, Member } from "../../shared/types.ts";
import { adoptNew, adoptSome, SECRETARY_ALWAYS, waitingAdoption, warmOrder, warmSecretaries, type AdoptSummary } from "../secretary-adopt.ts";
import { adoptionOf, openCarries, settleCarried } from "../secretary-carry.ts";
import type { Store } from "../store.ts";

/** 점검 간격, 그리고 되풀이해 실패할 때 늘어나는 간격의 끝. */
const CHECK_MS = 30_000, RETRY_MAX_MS = 5 * 60_000;
/** 대표가 글을 잇따라 보내도 이 안에는 다시 하지 않는다. DB 사본부터 실패하는 서버에서 글마다 멈칫하지 않게. */
const OWNER_RETRY_MS = 10_000;
/** 업데이트한 뒤 이동안은 대표의 글 말고 다른 까닭(소식 등)으로 뜨는 비서를 한 번에 하나로 줄인다: 여러 프로젝트에서 일이 돌고 있으면 비서가 한꺼번에 뜬다. */
const GENTLE_MS = 60 * 60_000;
/** 띄우는 중이라고 적은 것이 이보다 오래면 세지 않는다. 뜨지 못한 비서 하나가 나머지를 막지 않게. */
const OPENING_MAX_MS = 60_000;

export interface AdoptionFlowPort {
  readonly store: Store;
  readonly home: string;
  /** 시험용: 문지기를 켠 것으로 본다. */
  readonly always?: boolean;
  closed(): boolean;
  /** 대표가 비서 설정이나 보관을 바꾸는 중이다. 그것이 끝난 뒤에 본다. */
  changing(projectId: string): boolean;
  inTurn(memberId: string): boolean;
  /** 떠 있는 서버에서 방금 옮겼다. 메모리에 든 것을 맞추고, 기다리는 전달을 민다. */
  adopted(projectId: string): void;
  /** 자리만 있는 비서의 세션을 띄운다. */
  open(secretary: Member): Promise<unknown>;
  /** 사용 한도·연결 장애로 멈췄거나 깨어 있는 직원이 상한이라 지금은 미리 띄우지 않을 비서인가. */
  held(secretary: Member): boolean;
}

export class AdoptionFlow {
  /** 서버가 뜰 때의 전환 결과. 디스크가 가득 차면 실패 기록도 DB 에 남지 않으므로 까닭(backupError)을 여기에도 둔다. */
  startup: AdoptSummary | null = null;
  private readonly tries = new Map<string, { at: number; fails: number }>();
  private checkedAt = 0;
  /** 업데이트 뒤 첫 한 시간 동안 지금 띄우는 중인 비서와 시작한 때. */
  private readonly opening = new Map<string, number>();

  constructor(private readonly port: AdoptionFlowPort) {}

  private get on(): boolean { return this.port.always ?? SECRETARY_ALWAYS; }
  private get adoptPort() { return { store: this.port.store, home: this.port.home, dbPath: this.port.store.db.filename, always: this.on }; }

  /** 만든 바로 뒤. 새 프로젝트는 처음부터 비서와 일한다. cli 는 만드는 화면에서 고른 비서의 AI. */
  created(projectId: string, cli?: CliProvider): void {
    if (this.on) adoptNew(this.adoptPort, projectId, cli);
  }

  /** 보관을 푼 바로 뒤, 거래 밖. */
  unarchived(projectId: string): void {
    if (this.on) this.adopt([projectId], "unarchive", Date.now());
  }

  /**
   * 대표 글을 적기 바로 앞. 앞서 옮기지 못한 프로젝트면 한 번 더 해 본다. 첫 await 앞에서 부르므로 동기다.
   * 때가 된 다른 프로젝트도 함께 옮긴다: 전환 앞의 사본(DB 전체)을 프로젝트마다 만들지 않고 하나로 끝내려는 것이다.
   */
  beforeOwnerMessage(projectId: string, now = Date.now()): void {
    const last = this.tries.get(projectId);
    if (!this.on || last && now - last.at < OWNER_RETRY_MS || !waitingAdoption(this.port.store, true).includes(projectId)) return;
    this.adopt([projectId, ...this.due(now).filter(id => id !== projectId)], "upgrade", now);
  }

  /** 대표가 '다시 시도'를 눌렀다(비서 설정을 바꾸는 중에 부른다). 간격을 기다리지 않는다. 옮길 것이 없거나 옮겼으면 true. */
  retryNow(projectId: string): boolean {
    if (!this.on || !waitingAdoption(this.port.store, true).includes(projectId)) return true;
    this.adopt([projectId], "upgrade", Date.now(), true);
    return !waitingAdoption(this.port.store, true).includes(projectId);
  }

  /** 틱마다 부른다. 30초에 한 번 본다. */
  tick(now = Date.now()): void {
    if (now - this.checkedAt < CHECK_MS) return;
    this.checkedAt = now;
    this.adopt(this.due(now), "upgrade", now);
    // 턴이 끝나며 적지 못한 끝(이어지지 않은 끊긴 턴, 대표가 그만 보낸 글, 직접 붙인 총괄).
    for (const { projectId, leadId } of openCarries(this.port.store)) this.settle(projectId, leadId, now);
  }

  /** 다시 해 볼 때가 된 프로젝트. */
  private due(now: number): string[] {
    return waitingAdoption(this.port.store, this.on).filter(projectId => {
      const last = this.tries.get(projectId);
      return !last || now - last.at >= Math.min(CHECK_MS * 2 ** (last.fails - 1), RETRY_MAX_MS);
    });
  }

  /** 총괄의 턴이 남길 글을 모두 남긴 뒤에 부른다. */
  settle(projectId: string, leadId: string, now = Date.now()): void {
    if (this.port.inTurn(leadId)) return;
    try { settleCarried(this.port.store, projectId, now); }
    catch (e) { console.warn(`[비서 전환] ${projectId}: 이어 답하기를 마쳤다고 적지 못했습니다:`, (e as Error).message); }
  }

  /** 서버가 다 뜬 뒤. 이번에 옮긴 프로젝트 가운데 최근에 쓰던 몇 곳의 비서를 하나씩 미리 띄운다. 기다리지 않아도 된다. */
  warm(now = Date.now()): Promise<void> {
    const { store } = this.port, secretary = (projectId: string) => store.getSecretary(projectId);
    return warmSecretaries(warmOrder(store, this.startup?.adopted ?? [], now), {
      start: async projectId => {
        while (this.crowded("", Date.now()) && !this.port.closed()) await Bun.sleep(250);
        const member = secretary(projectId);
        if (!member || this.port.closed()) return;
        this.opening.set(member.id, Date.now());
        try { await this.port.open(member); } finally { this.opened(member.id); }
      },
      skip: projectId => { const member = secretary(projectId); return this.port.closed() || !member || this.port.changing(projectId) || this.port.held(member); },
    });
  }

  /** 세션이 없거나 잠든 비서를 pending 때문에 지금 띄워도 되는가. 된다고 했으면 띄우는 중으로 센다(opened 가 푼다). 대표의 글과 열린 결재의 소식은 기다리지 않는다. */
  mayOpen(secretary: Member, pending: readonly Delivery[], now = Date.now()): boolean {
    const adoption = secretary.kind === "secretary" ? adoptionOf(this.port.store, secretary.projectId) : null;
    if (adoption?.via !== "upgrade" || now - Date.parse(adoption.at) > GENTLE_MS) return true;
    if (this.crowded(secretary.id, now) && !pending.some(d => d.wake && (d.kind === "user_message" || this.tellsDecision(d)))) return false;
    this.opening.set(secretary.id, now);
    return true;
  }
  opened(memberId: string): void { this.opening.delete(memberId); }
  private crowded(except: string, now: number): boolean { return [...this.opening].some(([id, at]) => id !== except && now - at < OPENING_MAX_MS); }
  private tellsDecision(d: Delivery): boolean {
    return !!this.port.store.db.query("SELECT 1 FROM owner_digests w JOIN owner_digest_items i ON i.digest_id = w.id WHERE w.delivery_id = ? AND i.kind = 'decision_opened' LIMIT 1").get(d.id);
  }

  private adopt(asking: readonly string[], via: "upgrade" | "unarchive", now: number, asked = false): void {
    const { store } = this.port;
    // 거래 안에서는 전환 앞의 사본을 만들 수 없다. 다음 점검이 다시 본다.
    if (this.port.closed() || store.db.inTransaction) return;
    const projectIds = via === "upgrade" && !asked ? asking.filter(id => !this.port.changing(id)) : asking;
    if (!projectIds.length) return;
    const waited = new Set(waitingAdoption(store, true)), done = new Set(adoptSome(this.adoptPort, projectIds, via));
    if (done.size && this.startup) delete this.startup.backupError;
    for (const projectId of projectIds) {
      if (!done.has(projectId)) { this.tries.set(projectId, { at: now, fails: (this.tries.get(projectId)?.fails ?? 0) + 1 }); continue; }
      this.tries.delete(projectId);
      if (waited.has(projectId)) this.port.adopted(projectId);
    }
  }
}
