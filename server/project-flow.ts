// 0.4.0 의 새 기능을 켜고 끄는 설정과 능력 값. 명세는 0.4.0 의 1-3·1-4.
//
// 새 기능을 더하고 여는 법
// 1. 기능이 실제로 될 때 V040_READY 의 자기 칸을 true 로 둔다. false 면 능력 값(GET /api/capabilities)도 false 이고, 처음 값이 켜짐인 설정도
//    도구·지침·Project.flow 를 바꾸지 않는다. 0.4.0 의 것은 모두 켜져 있다. 켠 서버에서도 비서 모드와 작업본을 둘 다 끈 프로젝트는 0.3.5 와 글자까지 같다
//    (tests/worktree-session.test.ts 와 tests/checks-off.test.ts 가 본다).
// 2. 기능 코드는 늘 flowOn(store, projectId, "…") 으로 묻는다. 저장된 값(savedFlow)을 바로 쓰지 않는다.
// 3. 켜고 끌 때 할 일(표시 파일 지우기·프로그램 끄기 등)은 projectFlows(store).onChange 에 건다. 비서 모드·작업본을 바꾸면 고르지 않은 칸의 값도 따라
//    바뀌는데 그때는 부르지 않는다. 그 순간을 알아야 하면 그 모드를 바꾸는 자리에서 따로 다룬다(미리 보기 문은 http.ts 의 thenPreview).
// 4. github 를 켤 때의 검사는 projectFlows(store).checkGitHub 에 넣는다. 없으면 켤 수 없다(github_not_ready).
//
// store.ts 가 이 파일을 부르므로 Store 는 타입으로만 쓴다.
import type { Database } from "bun:sqlite";
import type { BuildQueueSetting, Project, ProjectFlow, ProjectFlowPatch } from "../shared/types.ts";
import type { ServerCapabilities } from "../shared/operations.ts";
import { ERROR_CODES } from "../shared/error-codes.ts";
import { isTime } from "./schedule-time.ts";
import type { Store } from "./store.ts";

type V040Capability = "interject" | "provisionalDecisions" | "buildQueue" | "changes" | "mergeCards" | "checkpoints" | "github" | "programs" | "preview" | "leftovers"
  | "ownerAddress" | "schedules" | "hqSecretary" | "briefing" | "suggestions" | "ownerMemory" | "recall" | "projectMemory";

/** 기능이 실제로 되는가. 이 한 표가 능력 값과 설정이 듣는지를 함께 정한다. */
export const V040_READY: Readonly<Record<V040Capability, boolean>> = {
  interject: true,
  provisionalDecisions: true,
  buildQueue: true,
  changes: true,
  mergeCards: true,
  checkpoints: true,
  github: true,
  programs: true,
  preview: true,
  leftovers: true,
  ownerAddress: true,
  schedules: true,
  hqSecretary: true,
  briefing: true,
  suggestions: true,
  ownerMemory: true,
  // 실제 AI 로 재서(scripts/recall-eval) 켰다. 비서의 지침이나 찾기를 고치면 다시 잰다.
  recall: true,
  projectMemory: true,
};

/** IAMCEO_INTERJECT=0 이면 바로 말 전하기를 모든 프로젝트에서 끈다(능력 값·설정·도구·지침이 함께). 서버를 다시 띄울 때 읽는다. */
export const readyNow = (): Readonly<Record<V040Capability, boolean>> => process.env.IAMCEO_INTERJECT === "0" ? { ...V040_READY, interject: false } : V040_READY;

/** 능력마다 있어야 하는 표·칸(이주가 되지 않은 DB 면 false). 없는 것은 늘 된다. */
type Need = readonly [table: string, column?: string];
const NEEDS: Partial<Record<V040Capability, Need>> = {
  interject: ["delivery_dispatches", "channel"],
  provisionalDecisions: ["decisions", "provisional_json"],
  mergeCards: ["server_cards"],
  checkpoints: ["turn_checkpoints"],
  github: ["github_targets"],
  programs: ["member_runs"],
  schedules: ["schedule_runs"],
  briefing: ["secretary_openers"],
  suggestions: ["secretary_openers"],
  ownerMemory: ["owner_memories"],
  // 가릴 자리를 적는 칸이 없으면 대표가 잊으라고 한 말이 그대로 나온다.
  recall: ["messages", "recall_cuts_json"],
  projectMemory: ["project_notes"],
};
/** 위에 더해 함께 있어야 하는 것. */
const ALSO: Partial<Record<V040Capability, readonly Need[]>> = {
  ownerMemory: [["messages", "owner_memory_json"], ["owner_memories", "until_date"]],
  recall: [["recall_hits"], ["messages", "recall_sources_json"], ["decisions", "retired_at"]],
  projectMemory: [["project_notes", "edited_by_owner"]],
};
/** 다른 기능이 켜져 있어야 되는 것. 알아 둘 것은 remember 로 적고 recall 로 찾는다: 찾지 못하면 적어도 소용이 없다. */
const WITH: Partial<Record<V040Capability, readonly V040Capability[]>> = { projectMemory: ["ownerMemory", "recall"] };

/** GET /api/capabilities 에 싣는 0.4.0 의 칸. 미리 보기(preview)는 문이 실제로 열렸는지를 그 갈래가 여기에 더한다. */
export function v040Capabilities(db: Database, ready: Readonly<Record<V040Capability, boolean>> = readyNow()): Pick<ServerCapabilities["capabilities"], V040Capability> {
  const has = ([table, column]: Need) => column
    ? !!db.query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column)
    : !!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
  const able = (key: V040Capability): boolean => ready[key] && [NEEDS[key], ...ALSO[key] ?? []].every(need => !need || has(need)) && (WITH[key] ?? []).every(able);
  return Object.fromEntries((Object.keys(ready) as V040Capability[]).map(key => [key, able(key)])) as Record<V040Capability, boolean>;
}

const schemas = new WeakMap<Database, Set<V040Capability>>();
/** 이 서버에서 그 기능이 지금 도는가. 표와 칸, 함께 켜져야 하는 것까지 본다(능력 값과 같은 답). 있던 표와 칸은 없어지지 않으므로 있음만 기억한다. */
export function v040On(db: Database, key: V040Capability): boolean {
  if (![key, ...WITH[key] ?? []].every(each => V040_READY[each])) return false;
  const known = schemas.get(db) ?? new Set<V040Capability>();
  schemas.set(db, known);
  if (!known.has(key) && v040Capabilities(db)[key]) known.add(key);
  return known.has(key);
}

// ---- 프로젝트마다 고르는 기능 ----
export type FlowFeature = "interject" | "provisional" | "checkpoints" | "github" | "programs" | "briefing" | "suggestions";
const FEATURE_CAPABILITY: Readonly<Record<FlowFeature, V040Capability>> = {
  interject: "interject", provisional: "provisionalDecisions", checkpoints: "checkpoints", github: "github", programs: "programs", briefing: "briefing", suggestions: "suggestions",
};
const FEATURES = Object.keys(FEATURE_CAPABILITY) as FlowFeature[];

/** settings 의 키. { [projectId]: 고른 칸 } */
export const PROJECT_FLOW_KEY = "projectFlow";
export const BUILD_QUEUE_KEY = "buildQueue";
export const PROVISIONAL_WAIT_MINUTES = { min: 10, max: 240, initial: 30 } as const;
/** 아침 브리핑의 처음 시각(대표와 맞춘 값). */
export const DEFAULT_BRIEFING_TIME = "10:00";
export const DEFAULT_BUILD_QUEUE: BuildQueueSetting = { enabled: false, slots: 1 };

type FlowStore = Pick<Store, "db" | "secretaryModeOn" | "worktreeModeOn">;

function readObject(store: Pick<Store, "db">, key: string): Record<string, unknown> {
  const row = store.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
  try {
    const value: unknown = row ? JSON.parse(row.value) : null;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
function writeObject(store: Pick<Store, "db">, key: string, value: unknown): void {
  store.db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

/** 이 프로젝트의 설정: 고른 칸은 그 값, 나머지는 처음 값. 본사는 모두 false. 깨진 값은 처음 값으로 읽는다. */
export function savedFlow(store: FlowStore, projectId: string): ProjectFlow {
  const off: ProjectFlow = { interject: false, provisional: false, provisionalWaitMinutes: PROVISIONAL_WAIT_MINUTES.initial, checkpoints: false, github: false, programs: false,
    briefing: false, briefingTime: DEFAULT_BRIEFING_TIME, suggestions: false };
  if (store.db.query<{ is_hq: number }, [string]>("SELECT is_hq FROM projects WHERE id = ?").get(projectId)?.is_hq) return off;
  const raw = readObject(store, PROJECT_FLOW_KEY)[projectId];
  const saved = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const secretary = store.secretaryModeOn(projectId), team = secretary || store.worktreeModeOn(projectId);
  const pick = (key: FlowFeature, initial: boolean) => typeof saved[key] === "boolean" ? saved[key] : initial;
  const wait = saved.provisionalWaitMinutes, github = pick("github", false);
  return {
    interject: pick("interject", secretary),
    provisional: pick("provisional", false),
    provisionalWaitMinutes: Number.isInteger(wait) && (wait as number) >= PROVISIONAL_WAIT_MINUTES.min && (wait as number) <= PROVISIONAL_WAIT_MINUTES.max ? wait as number : PROVISIONAL_WAIT_MINUTES.initial,
    checkpoints: pick("checkpoints", team),
    github,
    ...(github && typeof saved.githubRepo === "string" && saved.githubRepo ? { githubRepo: saved.githubRepo } : {}),
    programs: pick("programs", team),
    // 비서가 없으면 먼저 말을 걸 이가 없다: 고른 값이 있어도 비서 모드를 끈 동안은 꺼짐이다.
    briefing: secretary && pick("briefing", true),
    briefingTime: typeof saved.briefingTime === "string" && isTime(saved.briefingTime) ? saved.briefingTime : DEFAULT_BRIEFING_TIME,
    suggestions: secretary && pick("suggestions", true),
    ...(typeof saved.commitWithoutAsking === "boolean" ? { commitWithoutAsking: saved.commitWithoutAsking } : {}),
  };
}

/** 커밋도 대표 승인을 받는 프로젝트인가. 비서 모드의 '맡은 일 안의 커밋은 묻지 않는다'를 끈 곳이고, 고른 적이 없으면 아니다. */
export const asksToCommit = (store: FlowStore, projectId: string): boolean => savedFlow(store, projectId).commitWithoutAsking === false;

/** 이 프로젝트에서 그 기능이 지금 듣는가(기능이 되고, 켜져 있음). 아직 안 되는 기능이면 DB 를 읽지 않는다. */
export function flowOn(store: FlowStore, projectId: string, feature: FlowFeature, ready: Readonly<Record<V040Capability, boolean>> = readyNow()): boolean {
  return ready[FEATURE_CAPABILITY[feature]] && savedFlow(store, projectId)[feature];
}

/** 반영 카드와 겹침 경고(S5)를 쓰는 프로젝트인가. 작업본을 켰다가 끈 프로젝트는 남은 작업본이 있어도 비서 모드까지 꺼져 있으면 예전의 team_merge 와 글 그대로다. */
export function mergeCardsOn(store: Pick<Store, "secretaryModeOn" | "worktreeModeOn">, projectId: string): boolean {
  return readyNow().mergeCards && (store.worktreeModeOn(projectId) || store.secretaryModeOn(projectId));
}

/** 지침에 넘길 켜진 기능(roles.ts RoleVars.FLOW). 하나도 없으면 빈 객체라 지침이 그대로다. */
export function flowRoles(store: FlowStore, projectId: string, ready: Readonly<Record<V040Capability, boolean>> = readyNow()): { FLOW?: Partial<Record<Exclude<FlowFeature, "checkpoints" | "briefing" | "suggestions">, boolean>> & Partial<Record<"macFlow" | "siteLogin" | "siteLoginOwn" | "siteLoginAside" | "siteLoginCustom" | "siteLoginTalk", boolean>>; WEB_BROWSER?: string } {
  const on = (["interject", "provisional", "programs", "github"] as const).filter(key => flowOn(store, projectId, key, ready));
  // 0.5.0: PM 이 roster 첫 줄(이 Mac 의 크기와 여유)에 맞춰 나누는 법. 줄이 꺼져 있어도 준다.
  return on.length ? { FLOW: { ...Object.fromEntries(on.map(key => [key, true])), ...(on.includes("programs") && ready.buildQueue ? { macFlow: true } : {}) } } : {};
}

/** Project.flow: 듣는 기능이 하나라도 켜진 프로젝트에만. 아직 안 되는 기능은 false 로 싣는다. */
export function projectFlowField(store: FlowStore, projectId: string, ready: Readonly<Record<V040Capability, boolean>> = readyNow()): { flow?: ProjectFlow } {
  if (!FEATURES.some(key => ready[FEATURE_CAPABILITY[key]])) return {};
  const flow = savedFlow(store, projectId);
  for (const key of FEATURES) if (!ready[FEATURE_CAPABILITY[key]]) flow[key] = false;
  if (!flow.github) delete flow.githubRepo;
  return FEATURES.some(key => flow[key]) ? { flow } : {};
}

/** 설정을 바꾸지 못했다. ApiError 를 만드는 것은 경로(routes/flow.ts)가 한다(store.ts 와 서로 부르지 않게). */
export class FlowRefused extends Error {
  constructor(readonly code: "flow_hq_unsupported" | "github_not_ready", message: string = ERROR_CODES[code].ko) { super(message); }
}

type FlowChange = (projectId: string, before: ProjectFlow, after: ProjectFlow) => void;

export class ProjectFlows {
  /** github 를 켤 때 gh·로그인·origin·쓰기 권한을 보고 저장소(owner/name)를 준다. 걸리면 FlowRefused("github_not_ready", 까닭). S7 이 넣는다. */
  checkGitHub: ((project: Project) => Promise<string>) | null = null;
  private readonly changed: FlowChange[] = [];
  constructor(private readonly store: Store) {}

  /** 설정이 저장된 뒤에 부른다. 하나가 실패해도 나머지는 돈다. */
  onChange(listener: FlowChange): void { this.changed.push(listener); }

  get(projectId: string): ProjectFlow { return savedFlow(this.store, projectId); }

  /** 보낸 칸만 바꾼다. */
  async set(projectId: string, patch: ProjectFlowPatch): Promise<ProjectFlow> {
    const project = this.store.requireProject(projectId);
    if (project.isHq) throw new FlowRefused("flow_hq_unsupported");
    let repo: string | null = null;
    if (patch.github && !this.get(projectId).github) {
      if (!this.checkGitHub) throw new FlowRefused("github_not_ready");
      repo = await this.checkGitHub(project);
    }
    return this.save(projectId, patch, repo);
  }
  /** 기다릴 것이 없는 저장. github 를 켜는 것만 set 을 거친다. */
  save(projectId: string, patch: ProjectFlowPatch, repo: string | null = null): ProjectFlow {
    const { before, after } = this.store.transaction(() => {
      this.store.requireProject(projectId);
      const before = this.get(projectId), map = readObject(this.store, PROJECT_FLOW_KEY), raw = map[projectId];
      const next: Record<string, unknown> = { ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) };
      for (const [key, value] of Object.entries(patch)) if (value !== undefined) next[key] = value;
      if (repo) next.githubRepo = repo;
      if (patch.github === false) delete next.githubRepo;
      writeObject(this.store, PROJECT_FLOW_KEY, { ...map, [projectId]: next });
      return { before, after: this.get(projectId) };
    });
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      this.store.touchProject(projectId);
      for (const listener of this.changed) {
        try { listener(projectId, before, after); } catch (e) { console.warn("[flow] 설정이 바뀐 뒤의 일을 하지 못했습니다:", (e as Error)?.message ?? e); }
      }
    }
    return after;
  }
}

const flows = new WeakMap<Database, ProjectFlows>();
/** 이 저장소의 설정(같은 DB 면 같은 것). */
export function projectFlows(store: Store): ProjectFlows {
  let found = flows.get(store.db);
  if (!found) { found = new ProjectFlows(store); flows.set(store.db, found); }
  return found;
}

/** 프로젝트를 지우는 거래 안에서 그 프로젝트의 줄을 뺀다. */
export function forgetFlow(store: Pick<Store, "db">, projectId: string): void {
  const map = readObject(store, PROJECT_FLOW_KEY);
  if (!(projectId in map)) return;
  delete map[projectId];
  writeObject(store, PROJECT_FLOW_KEY, map);
}

// ---- S3 빌드 줄의 설정(줄 자체는 그 갈래가 만든다) ----
/** 고르지 않은 서버의 처음 값. 줄(build-lane.ts)이 이 Mac 의 크기를 보고 정한다. 정하지 않으면 끔이다. */
const queueDefault = new WeakMap<Store["db"], boolean>();
export function setBuildQueueDefault(store: Pick<Store, "db">, on: boolean): void { queueDefault.set(store.db, on); }
/** auto 면 함께 돌릴 수를 이 Mac 의 크기와 여유로 정한다. 0.4.0 은 켜기만 해도 1을 적었으므로, auto 칸이 없고 1이면 고른 것이 아니라 자동으로 읽는다. */
export function buildQueueSetting(store: Pick<Store, "db">): BuildQueueSetting {
  const saved = readObject(store, BUILD_QUEUE_KEY), chosen = saved.slots === 2 || saved.slots === 3 ? saved.slots : null;
  const auto = typeof saved.auto === "boolean" ? saved.auto : chosen === null;
  return { enabled: typeof saved.enabled === "boolean" ? saved.enabled : queueDefault.get(store.db) ?? DEFAULT_BUILD_QUEUE.enabled, slots: auto ? DEFAULT_BUILD_QUEUE.slots : chosen ?? 1, ...(auto ? { auto } : {}) };
}
/** 지금 줄을 세우는가. 기능이 아직 안 되는 서버(능력 값)에서는 설정이 켜져 있어도 세우지 않는다. */
export function buildQueueOn(store: Pick<Store, "db">): boolean { return readyNow().buildQueue && buildQueueSetting(store).enabled; }
export function saveBuildQueueSetting(store: Pick<Store, "db" | "transaction">, patch: Partial<BuildQueueSetting>): BuildQueueSetting {
  return store.transaction(() => {
    // 수를 고르면 자동이 풀린다(옛 앱은 auto 를 모른다). 고르지 않은 칸은 적지 않는다: 적으면 처음 값이 바뀌어도 따라가지 못한다.
    const given = Object.fromEntries(Object.entries({ ...(patch.slots !== undefined ? { auto: false } : {}), ...patch }).filter(([, value]) => value !== undefined));
    writeObject(store, BUILD_QUEUE_KEY, { ...readObject(store, BUILD_QUEUE_KEY), ...given });
    return buildQueueSetting(store);
  });
}
