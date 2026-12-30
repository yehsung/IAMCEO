// 비서 AI 자동 전환의 기록. 프로젝트마다 지금 상태 한 줄, 한 번의 한도마다 무엇을 알렸는지 한 줄이다. 옛 서버는 두 표를 모르고 지나간다.
import type { CliProvider, Member, SecretaryAiSwitch, SecretaryAiSwitchReq } from "../shared/types.ts";
import { newId } from "./db.ts";
import type { AiNotice } from "./secretary-ai-text.ts";
import type { SwitchBlock } from "./secretary-switch.ts";
import type { Store } from "./store.ts";

export interface AiSwitchRecord {
  /** 고칠 때마다 커진다. 읽는 사이 바뀌었는지 이것으로 안다. */
  rev: number;
  episode: string;
  /** idle: 평소. 다시 누른 요청과, 돌아오자마자 또 막힌 것을 알아보려고 남겨 둔다. */
  state: SecretaryAiSwitch["state"] | "idle";
  from: CliProvider;
  to: CliProvider | null;
  window: SecretaryAiSwitch["window"];
  resetsAt: string | null;
  since: string;
  messageId: string | null;
  choices?: CliProvider[];
  why?: SecretaryAiSwitch["why"];
  cause?: SecretaryAiSwitch["cause"];
  /** 원래 AI 의 한도 글과, 걸린 때. */
  raw: string;
  limitedAt: string;
  /** 비서가 원래 AI 에서 쓰던 모델과 생각 깊이. */
  origin: Pick<Member, "modelOverride" | "effortOverride">;
  /** 빌린 동안 대표가 고른 모델과 생각 깊이. */
  picked?: { model?: string | null; effort?: string | null };
  /** 이 AI 로 옮기는 중이다. */
  moving?: { to: CliProvider };
  /** 어디로 갈지 정해야 한다. judgedAt 은 마지막으로 정한 때(ms). */
  judge?: boolean;
  judgedAt?: number;
  /** 이때(ms) 다시 판정한다: 5분 안에 온 대표의 말, 빌릴 AI 의 한도가 풀리는 때, 못 연 AI 를 다시 열어 볼 때. */
  judgeAt?: number;
  /** 원래 AI 를 이어 봤는데 또 막힌 횟수와 마지막 때(ms). 남았다는 사용량 읽기를 한동안 믿지 않는다. */
  doubt?: { n: number; at: number };
  /** 이번 판정에서 뜨지 않은 AI 와, 잇달아 빌리지 못한 횟수. */
  failed?: CliProvider[];
  fails?: number;
  /** 뜨지 않은 AI 를 이때(ms)까지는 다시 고르지 않는다. */
  failedUntil?: number;
  /** 빌렸다가 그 AI 도 한도로 막혔다. 남았다는 기록과 상관없이 이때(ms)까지는 다시 빌리지 않는다. */
  spent?: { cli: CliProvider; until: number };
  /** 비서가 바빠서 옮기지 못한 횟수와, 다시 해 볼 때(ms). busyAt 은 처음 못 옮긴 때다. */
  busy?: number;
  retryAt?: number;
  busyAt?: number;
  /** 오래 돌아가지 못해, 기다리는 말은 빌린 AI 가 먼저 답한다. */
  yield?: boolean;
  /** 비서의 입력칸을 쓸 수 없어 못 옮겼다. 입력칸이 다시 비어 보이면 바로 옮긴다. */
  blocked?: SwitchBlock;
  /** 돌려놓으려고 세션을 끝내는 중이다. 재우며 붙잡힌 글은 다시 줄에 세워야 한다. */
  resting?: boolean;
  /** 돌아갔다가 한 번도 답하지 못하고 또 막힌 횟수. */
  relapses?: number;
  /** 원래 AI 를 다시 볼 때(ms)와, 읽지 못한 횟수. */
  checkAt?: number;
  tries?: number;
  /** 빌린 AI 를 더 쓸 수 없어 원래 AI 로 돌아가 기다린다. */
  drain?: "drained" | "unavailable";
  /** 대표가 방금 눌러서 하는 일이다. 알리지 않는다. */
  hush?: boolean;
  /** 대표가 바뀐 줄 모르게 되돌린다: 글도 남기지 않는다. */
  silent?: boolean;
  /** 원래 AI 로 돌아갔다가 또 막혔다. 이 AI 로 조용히 다시 간다. */
  again?: CliProvider;
  /** 돌아갈 AI 의 한도가 풀렸다. */
  open?: boolean;
  /** 돌아갈 AI 에 로그인되어 있지 않다. */
  signedOut?: boolean;
  /** 이번 한도에서 이 비서가 이미 한 말. */
  told?: AiNotice[];
  /** 이 비서가 빌린 적이 있는 AI. 대표가 고른 AI 로 보지 않는다. */
  lent?: CliProvider[];
  /** 마지막으로 돌아온 때와 까닭. proved: 그 뒤 원래 AI 가 한 번이라도 답했다. */
  back?: { at: number; cause: NonNullable<SecretaryAiSwitch["cause"]>; proved?: boolean };
  /** 마지막으로 받은 누르기. 같은 것이 또 오면 그대로 답한다. */
  press?: SecretaryAiSwitchReq;
}
/** 비서가 지금 빌려 쓰는(여는 중인 것도) AI 와, 빌린 적이 있는 AI. */
export function lentAis(store: Pick<Store, "db">, projectId: string): { now: CliProvider | null; all: CliProvider[] } {
  if (!store.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secretary_ai_switches'").get()) return { now: null, all: [] };
  const rec = parse<AiSwitchRecord>(store.db.query<{ state_json: string }, [string]>("SELECT state_json FROM secretary_ai_switches WHERE project_id = ?").get(projectId)?.state_json);
  return { now: rec?.moving?.to ?? (rec?.state === "switched" || rec?.state === "returning" ? rec.to : null), all: rec?.lent ?? [] };
}
export type EpisodeAlert = "switched" | "returned" | "ask" | "stuck";
/** 한 AI 의 한 번의 한도. 여러 비서가 함께 걸려도 하나다. */
export interface Episode { id: string; cli: CliProvider; startedAt: number; closedAt: number | null; alerts: EpisodeAlert[]; askedAt?: number }

/** 아직 그 한도를 기다리는 기록인가. 풀리는 때를 모르면 걸린 지 하루까지, 돌아갈 때를 정해 두었으면 그때까지다. */
const current = (rec: AiSwitchRecord, now: number, within: number): boolean =>
  now <= Math.max(rec.resetsAt ? Date.parse(rec.resetsAt) + within : Date.parse(rec.limitedAt) + 24 * 3_600_000, (rec.checkAt ?? 0) + within);

/** 끝난 한도는 이만큼 지나면 지운다. 묻는 간격(7일)보다 길다. */
const KEEP_MS = 30 * 24 * 3_600_000;

export class AiSwitchBook {
  constructor(private readonly store: Store) {}

  /** 표가 있는가. 만들지 못한 DB 에서는 자동 전환 없이 예전처럼 카드로 기다린다. */
  ready(): boolean { return this.found ||= this.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('secretary_ai_switches', 'secretary_ai_episodes')").get()?.n === 2; }
  private found = false;

  get(projectId: string): AiSwitchRecord | null {
    if (!this.ready()) return null;
    return parse<AiSwitchRecord>(this.store.db.query<{ state_json: string }, [string]>("SELECT state_json FROM secretary_ai_switches WHERE project_id = ?").get(projectId)?.state_json);
  }
  all(): [string, AiSwitchRecord][] {
    if (!this.ready()) return [];
    return this.store.db.query<{ project_id: string; state_json: string }, []>("SELECT s.project_id, s.state_json FROM secretary_ai_switches s JOIN projects p ON p.id = s.project_id WHERE p.archived = 0 ORDER BY p.created_at, p.rowid").all()
      .flatMap(row => { const rec = parse<AiSwitchRecord>(row.state_json); return rec ? [[row.project_id, rec] as [string, AiSwitchRecord]] : []; });
  }
  put(projectId: string, rec: AiSwitchRecord): void {
    this.store.db.query("INSERT INTO secretary_ai_switches (project_id, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at")
      .run(projectId, JSON.stringify(rec), new Date().toISOString());
  }

  private episodes(): Episode[] {
    if (!this.ready()) return [];
    return this.store.db.query<{ state_json: string }, []>("SELECT state_json FROM secretary_ai_episodes ORDER BY rowid DESC").all().flatMap(row => parse<Episode>(row.state_json) ?? []);
  }
  episode(id: string): Episode | null { return this.episodes().find(e => e.id === id) ?? null; }
  /** 이 AI 의 지금 한도. 풀린 지 within 이 안 지났으면 같은 한도로 본다. */
  episodeFor(cli: CliProvider, now: number, within: number): Episode | null {
    const last = this.episodes().find(e => e.cli === cli);
    if (!last) return null;
    if (last.closedAt !== null) return now - last.closedAt <= within ? last : null;
    // 아무도 쓰지 않는데 닫히지 않은 것은 프로젝트가 지워지거나 비서의 AI 가 바뀌어 남은 것이다.
    // 실행을 끈 프로젝트에 풀리는 때가 지난 채 남은 기록도 세지 않는다. 세면 몇 주 뒤의 새 한도가 옛 한도로 보여 알림이 가지 않는다.
    return this.all().some(([, rec]) => rec.state !== "idle" && rec.episode === last.id && current(rec, now, within)) || now - last.startedAt <= within ? last : null;
  }
  newEpisode(cli: CliProvider, now: number): Episode {
    const made: Episode = { id: newId("lim_"), cli, startedAt: now, closedAt: null, alerts: [] };
    for (const old of this.episodes()) if (now - old.startedAt > KEEP_MS && !this.all().some(([, rec]) => rec.episode === old.id)) this.store.db.query("DELETE FROM secretary_ai_episodes WHERE id = ?").run(old.id);
    this.saveEpisode(made);
    return made;
  }
  saveEpisode(episode: Episode): void {
    this.store.db.query("INSERT INTO secretary_ai_episodes (id, state_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json").run(episode.id, JSON.stringify(episode));
  }
  closeEpisode(id: string, now: number): void { const episode = this.episode(id); if (episode && episode.closedAt === null) this.saveEpisode({ ...episode, closedAt: now }); }
  /** 마지막으로 대표에게 물은 때(ms). 없으면 0. */
  lastAskedAt(): number { return Math.max(0, ...this.episodes().map(e => e.askedAt ?? 0)); }
}

function parse<T>(json: string | null | undefined): T | null {
  try { const value: unknown = JSON.parse(json ?? "null"); return value && typeof value === "object" ? value as T : null; } catch { return null; }
}
