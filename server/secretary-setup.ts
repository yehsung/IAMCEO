// 0.4.0 비서가 쓸 AI 를 정하는 규칙과, 비서가 아직 답할 수 없는 까닭(Project.secretary.setup), 안내 카드의 볼 것·본 것.
//
// 지키는 것 하나: 대표가 누르지 않고는 그 프로젝트에서 쓴 적도 고른 적도 없는 AI 로 비서가 뜨지 않는다(대화가 새 회사로 가지 않는다).
// 그래서 저절로 고르는 것은 늘 allowedSecretaryAis 안에서만 하고, 그 밖의 AI 는 offer 로 보이기만 한다.
//
// 이 파일은 AI CLI 를 부르지 않는다. 설치·로그인 상태는 부르는 쪽이 읽어 넘긴다(모르면 unknown).
import type { CliProvider, Member, SecretarySetup } from "../shared/types.ts";
import { lentAis } from "./secretary-auto-store.ts";
import { saveSetting, settingObject } from "./secretary-carry.ts";
import type { Store } from "./store.ts";

/** 써 본 AI 가 여럿일 때 고르는 차례. */
const ORDER: readonly CliProvider[] = ["gemini", "claude", "codex"];
const isCli = (value: unknown): value is CliProvider => ORDER.includes(value as CliProvider);

/** 설치·로그인 읽기의 답. unknown 은 읽지 못했거나 아직 읽지 않았다. */
export type AiReadiness = "ready" | "not_installed" | "login_needed" | "unknown";
export type AiReadinessMap = Partial<Record<CliProvider, AiReadiness>>;
const blockedBy = (state: AiReadiness | undefined): "not_installed" | "login_needed" | null => state === "not_installed" || state === "login_needed" ? state : null;

/** 이 프로젝트의 비서 AI 를 정할 근거. 모두 DB 에서 읽는다. */
export interface SecretaryAiTrace {
  /** 비서의 지금 AI. 그 AI 로 세션을 연 적이 있을 때만. 바꾸면 이어 온 대화를 잃는다. */
  opened: CliProvider | null;
  /** 비서가 마지막으로 세션을 연 AI. 지금 AI 로는 아직 열지 못했으면 opened 와 다르다. 세션을 연 적이 없는 비서면 null. */
  talked: CliProvider | null;
  /** 저장된 비서 설정(settings.secretaryMode). 고른 적이 없으면 null. */
  saved: { enabled: boolean; cli: CliProvider } | null;
  /** 이 프로젝트에서 세션을 연 AI. */
  used: CliProvider[];
  /** 만들 때 고른 총괄의 AI. */
  chief: CliProvider;
}

export function readSecretaryAiTrace(store: Pick<Store, "db" | "getSecretary" | "chiefCli" | "previousSessionFor">, projectId: string): SecretaryAiTrace {
  const saved = settingObject(store, "secretaryMode")[projectId] as { enabled?: unknown; cli?: unknown } | undefined;
  const secretary = store.getSecretary(projectId), lent = lentAis(store, projectId);
  // 0.5.0: 비서가 사용 한도 때문에 잠시 빌린 AI 는 이 프로젝트에서 쓰던 AI 가 아니다. 팀원이 쓴 것이면 쓰던 것이다.
  const used = new Set(store.db.query<{ cli: string }, [string, string, string]>(`SELECT cli FROM members WHERE project_id = ?1 AND session_id IS NOT NULL AND NOT (id = ?2 AND cli IN (SELECT value FROM json_each(?3)))
    UNION SELECT h.cli FROM member_session_history h JOIN members m ON m.id = h.member_id WHERE m.project_id = ?1 AND h.session_id IS NOT NULL AND NOT (m.id = ?2 AND h.cli IN (SELECT value FROM json_each(?3)))`)
    .all(projectId, secretary?.id ?? "", JSON.stringify(lent.all)).map(r => r.cli));
  // 빌려 쓰는 동안에는 그 AI 로 이어 연다(첫 말을 나누기 전이라 세션 번호를 아직 몰라도).
  const opened = secretary && (lent.now === secretary.cli || secretary.sessionId || store.previousSessionFor(secretary.id, secretary.cli)) ? secretary.cli : null;
  const last = secretary && !opened ? store.db.query<{ cli: string }, [string, string]>("SELECT cli FROM member_session_history WHERE member_id = ? AND session_id IS NOT NULL AND cli NOT IN (SELECT value FROM json_each(?)) ORDER BY archived_at DESC, rowid DESC LIMIT 1").get(secretary.id, JSON.stringify(lent.all))?.cli : null;
  return {
    opened,
    talked: opened ?? (isCli(last) ? last : null),
    saved: saved && typeof saved === "object" ? { enabled: saved.enabled === true, cli: isCli(saved.cli) ? saved.cli : "gemini" } : null,
    used: ORDER.filter(cli => used.has(cli)),
    chief: store.chiefCli(projectId),
  };
}

/**
 * 비서가 쓸 AI. 이 Mac 에 묻지 않고 흔적만 본다.
 * 1. 켜 둔 비서가 세션을 열었으면 그 AI 그대로. 2. 켜 둔 설정, 또는 꺼 둔 설정의 claude·codex(대표가 고른 값이다: 서버의 처음 값은 gemini 뿐이었다).
 *    비서를 끈 채 AI 만 바꿔 두면 그 값은 '다음에 켤 때 쓸 AI'라서, 세션을 열었던 AI 보다 먼저다.
 * 3. 비서가 세션을 열었던 AI. 4. 써 본 AI 가운데 Gemini, Claude, Codex 차례(꺼 둔 설정의 gemini 는 처음 값일 수 있어 따로 보지 않는다).
 * 5. 아무 흔적도 없으면 총괄의 AI.
 */
export function chooseSecretaryAi(trace: SecretaryAiTrace): CliProvider {
  return allowedSecretaryAis(trace)[0]!;
}

/**
 * 묻지 않고 써도 되는 AI, 쓸 차례대로(하나 이상). 세션을 연 적이 있는 비서는 저절로 다른 AI 로 넘어가지 않으므로 하나뿐이다:
 * 이어 온 대화를 잃거나, 대표가 떠나기로 한 AI 로 대화가 되돌아가지 않게.
 */
export function allowedSecretaryAis(trace: SecretaryAiTrace): CliProvider[] {
  const { opened, talked, saved } = trace;
  if (opened && saved?.enabled) return [opened];
  const picked = saved && (saved.enabled || saved.cli !== "gemini") ? saved.cli : null;
  if (talked) return [picked ?? talked];
  const known = [...new Set([...(picked ? [picked] : []), ...trace.used])];
  return known.length ? known : [trace.chief];
}

export type SecretaryStart = { start: CliProvider } | { needs: Pick<SecretarySetup, "cli" | "reason" | "used" | "offer"> };

/**
 * 비서의 세션을 띄우기 바로 앞의 문. 쓰던 AI 가 되면(모름이면 되는 것으로 본다) 그것으로, 안 되면 다음 차례의 쓰던 AI 로 시작한다.
 * 쓰던 것이 모두 안 되면 시작하지 않는다: 쓴 적 없는 AI 는 된다고 아는 것만 offer 로 보인다(모름은 까닭이 되지 않는다).
 */
export function decideSecretaryStart(trace: SecretaryAiTrace, states: AiReadinessMap): SecretaryStart {
  const allowed = allowedSecretaryAis(trace), usable = allowed.find(cli => !blockedBy(states[cli]));
  if (usable) return { start: usable };
  const mine = new Set([...allowed, ...trace.used, ...(trace.opened ? [trace.opened] : []), ...(trace.talked ? [trace.talked] : []), ...(trace.saved && (trace.saved.enabled || trace.saved.cli !== "gemini") ? [trace.saved.cli] : [])]), ready = ORDER.filter(cli => states[cli] === "ready");
  const used = ready.filter(cli => mine.has(cli)), offer = ready.filter(cli => !mine.has(cli)), cli = allowed[0]!;
  return { needs: { cli, reason: blockedBy(states[cli])!, ...(used.length ? { used } : {}), ...(offer.length ? { offer } : {}) } };
}

/** 이만큼 잇달아 띄우지 못하면 '시작하지 못했어요'를 보인다. */
export const SETUP_FAILURES = 3;
/** 다시 해 보기까지 기다릴 시간: 30초에서 두 배씩, 길어야 5분. */
export const setupRetryMs = (failures: number): number => Math.min(30_000 * 2 ** Math.max(0, failures - 1), 300_000);

/** Project.secretary.setup. 따로 저장하지 않고 비서의 지금 형편에서 셈한다. 문제가 없으면 undefined(칸을 싣지 않는다). */
export function secretarySetup(facts: {
  secretary: Pick<Member, "cli"> | null;
  /** 세션이 살아 있거나, 자고 있어 부르면 이어 열리는가. */
  open: boolean;
  /** 지금 띄우는 중인가. */
  starting: boolean;
  /** 띄우기 바로 앞의 문에서 막혔는가(decideSecretaryStart). */
  blocked: Extract<SecretaryStart, { needs: unknown }>["needs"] | null;
  /** 잇달아 띄우지 못한 횟수와 마지막 까닭. */
  failures: number;
  error?: string | null;
}): SecretarySetup | undefined {
  const { secretary } = facts;
  if (!secretary) return undefined;
  if (facts.starting) return { state: "starting", cli: secretary.cli };
  if (facts.blocked) return { state: "needs_ai", ...facts.blocked };
  if (!facts.open && facts.failures >= SETUP_FAILURES) return { state: "failed", cli: secretary.cli, ...(facts.error ? { error: facts.error } : {}) };
  return undefined;
}

/** 비서가 말하지 못하는 동안인가. 그동안은 완료·막힘과 결재를 비서를 기다리지 않고 바로 알린다. */
export const secretarySilent = (setup: SecretarySetup | undefined): boolean => setup?.state === "needs_ai" || setup?.state === "failed";

// ---- 안내 카드('이제 비서에게 말하면 돼요') ----
const INTRO_KEY = "secretaryIntro";

/** 카드를 띄울지 이미 정했는가. */
export const secretaryIntroDecided = (store: Pick<Store, "db">): boolean => typeof settingObject(store, INTRO_KEY).due === "boolean";
/** 업데이트할 때 한 번만 정한다. 이미 정했으면 바꾸지 않는다. */
export function decideSecretaryIntro(store: Pick<Store, "db">, due: boolean): void {
  if (!secretaryIntroDecided(store)) saveSetting(store, INTRO_KEY, { due, seenAt: null });
}
/** GET /api/bootstrap 의 secretaryIntro. 볼 것이 있을 때만 true 를 싣는다. leadRulesUnused 는 그때만 묻는다(파일을 읽는다). */
export function secretaryIntroField(store: Pick<Store, "db">, leadRulesUnused: () => boolean = () => false): { secretaryIntro?: true; secretaryIntroLeadRules?: true } {
  const { due, seenAt } = settingObject(store, INTRO_KEY);
  return due === true && !seenAt ? { secretaryIntro: true, ...(leadRulesUnused() ? { secretaryIntroLeadRules: true as const } : {}) } : {};
}
/** POST /api/secretary-intro/seen. 어느 기기에서 닫아도 모두에서 사라진다. */
export function seeSecretaryIntro(store: Pick<Store, "db">, now = Date.now()): void {
  const intro = settingObject(store, INTRO_KEY);
  if (intro.due === true && !intro.seenAt) saveSetting(store, INTRO_KEY, { ...intro, seenAt: new Date(now).toISOString() });
}
