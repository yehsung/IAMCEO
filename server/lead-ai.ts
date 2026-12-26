// 0.5.0: 본사 AI 와 PM 이 처음 쓸 AI. Claude 만, Codex 만, Gemini 만 있는 Mac 에서도 저마다 첫 글부터 답한다. 고르는 차례는 ai-pick.ts.
//
// - 대표가 고르지 않았고 아직 한 번도 말하지 않은 본사 AI·PM 만 바꾼다. 말한 적이 있거나 고른 AI 는 못 쓰게 되어도 그대로 둔다.
// - 띄우기 바로 앞(Orchestrator.startManaged)에서 한 번 고른다. 나중에 AI 를 설치하거나 로그인하면 점검(tick)과 로그인 확인(recheck)이 다시 고른다.
// - 이미 있던 프로젝트에는 기록이 없다: 고른 것으로 본다. 본사만 기록이 없어도 처음 값(claude) 그대로이고 말한 적이 없으면 고르지 않은 것이다.
import { ERROR_CODES } from "../shared/error-codes.ts";
import type { CliProvider, Member, SecretaryAiState } from "../shared/types.ts";
import { aiBlocked, installedAi, knownAi, LEAD_AI_ORDER, pickAi } from "./ai-pick.ts";
import { loginStopped } from "./member-stops.ts";
import { CoreError } from "./runner/core-client.ts";
import { saveSetting, settingObject } from "./secretary-carry.ts";
import type { Store } from "./store.ts";

/** 설정 표의 칸. auto: 서버가 고른다(secretary 면 비서의 AI 도 따라간다). chosen: 대표가 골랐거나 이미 말했다. */
const KEY = "leadAi";
type Mark = { auto: true; secretary: boolean } | { auto: false };
/** 로그인 확인은 명령을 띄우므로, 로그인을 기다리는 동안 이보다 자주 다시 묻지 않는다. */
const LOGIN_CHECK_MS = 60_000;

export interface LeadAiPort {
  store: Store;
  closed(): boolean;
  /** 그 AI 를 지금 쓸 수 있는가. 묻는 길이 없는 서버(시험)면 null 이고, 그때는 아무것도 고르지 않는다. */
  readiness(): ((cli: CliProvider, fresh: boolean) => Promise<SecretaryAiState>) | null;
  known(cli: CliProvider): SecretaryAiState | undefined;
  dropGeminiRun(memberId: string): void;
  /** 세션을 띄우거나 닫는 중인가. 이때 명부의 AI 를 바꾸면 뜨는 세션과 어긋난다. */
  moving(memberId: string): boolean;
  /** 그 세션의 대화 기록이 CLI 에 남아 있는가(대표가 터미널에서만 이야기했으면 서버에는 글이 없다). */
  hasSession(member: Member): boolean;
  /** 로그인을 기다리며 멈춘 세션을 끝내고 다시 연다(다시 열 때 ready 를 지난다). */
  reopen(member: Member): Promise<void>;
  pump(memberId: string): void;
  /** 비서의 AI 도 바뀌었다. */
  secretaryChanged(): void;
}

export class LeadAi {
  private checking = false;
  private checkedAt = 0;
  constructor(private readonly port: LeadAiPort) {}

  private marks(): Record<string, Mark | undefined> { return settingObject(this.port.store, KEY) as Record<string, Mark | undefined>; }
  private mark(projectId: string, mark: Mark): void { saveSetting(this.port.store, KEY, { ...this.marks(), [projectId]: mark }); }

  /** AI 를 고르지 않고 만드는 프로젝트의 처음 AI. 묻는 길이 없으면 null(예전 처음 값). */
  async first(): Promise<CliProvider | null> { return this.port.readiness() ? await this.pick() ?? LEAD_AI_ORDER[0]! : null; }
  /** 이미 아는 것만으로 고른 값(앱이 새 프로젝트·새 팀장 창에 처음 보일 AI). 깔린 것이 없으면 null. */
  shown(): CliProvider | null { return knownAi(LEAD_AI_ORDER, cli => this.port.known(cli) ?? "unknown"); }
  /** first 로 만든 프로젝트다. 말하기 전까지는 다시 고를 수 있다. */
  created(projectId: string, secretary: boolean): void { this.mark(projectId, { auto: true, secretary }); }
  /** 대표가 이 프로젝트의 본사 AI·PM 의 AI 를 골랐다. 바꾸지 못하고 끝났으면 돌려받은 것을 불러 앞 기록으로 되돌린다. */
  chosen(projectId: string): () => void {
    const before = this.marks()[projectId];
    if (before?.auto === false) return () => {};
    this.mark(projectId, { auto: false });
    return () => {
      const { [projectId]: _chosen, ...others } = this.marks();
      saveSetting(this.port.store, KEY, before ? { ...others, [projectId]: before } : others);
    };
  }

  /** 서버가 골라도 되는 프로젝트인가. */
  picks(projectId: string): boolean {
    const { store } = this.port, mark = this.marks()[projectId];
    if (!this.port.readiness() || mark?.auto === false) return false;
    if (!mark && !(store.getProject(projectId)?.isHq && store.chiefCli(projectId) === LEAD_AI_ORDER[0])) return false;
    const lead = store.getConductor(projectId);
    if (!lead || lead.origin === "runner" && !this.spoke(lead)) return true;
    this.chosen(projectId);
    return false;
  }
  /** 비서의 AI 도 PM 을 따라가는 프로젝트인가. */
  withSecretary(projectId: string): boolean { const mark = this.marks()[projectId]; return mark?.auto === true && mark.secretary && this.picks(projectId); }
  /** 이 세션에 글이 들어갔거나 말한 적이 있는가. 실행 기록은 오래되면 지워지므로 글과 지난 세션도 본다. */
  private spoke(lead: Member): boolean {
    return !!lead.sessionId && this.port.hasSession(lead) || !!this.port.store.db.query(`SELECT 1 WHERE EXISTS (SELECT 1 FROM execution_journal WHERE member_id = ?1)
      OR EXISTS (SELECT 1 FROM messages WHERE project_id = ?2 AND member_id = ?1 AND mine = 0 AND who <> '시스템')
      OR EXISTS (SELECT 1 FROM member_session_history WHERE member_id = ?1 AND session_id IS NOT NULL)`).get(lead.id, lead.projectId);
  }

  /** 지금 시작할 AI. 쓸 수 있는 것이 없으면 깔려 있는 것(로그인 안내가 이어진다), 그것도 없으면 null. */
  private async pick(): Promise<CliProvider | null> {
    const read = this.port.readiness()!;
    if (this.port.known(LEAD_AI_ORDER[0]!) === "ready") return LEAD_AI_ORDER[0]!;
    // 담아 둔 '로그인 필요'는 한 번 새로 읽는다: 방금 터미널에서 로그인했을 수 있다.
    const { cli, states } = await pickAi(LEAD_AI_ORDER, async one => {
      const state = await read(one, false);
      return state === "login_needed" ? read(one, true) : state;
    });
    return cli ?? installedAi(LEAD_AI_ORDER, states);
  }

  /** 띄우기 바로 앞. 고른 AI 로 맞춘 팀원을 준다(그대로면 같은 객체). 깔린 AI 가 하나도 없으면 띄우지 않는다. */
  async ready(member: Member): Promise<Member> {
    const cli = await this.pick();
    if (!cli) throw new CoreError("unavailable", ERROR_CODES.ai_not_installed.ko, false, "rejected", undefined, "ai_not_installed");
    // 묻는 사이에 대표가 골랐으면 그대로 둔다.
    if (this.picks(member.projectId)) this.wear(member.projectId, cli);
    // 건네받은 member 는 낡았을 수 있다(묻는 사이에 check 가 바꿨거나, 앞선 띄우기가 실패해 다시 온 부름이다). 명부의 AI 로 띄운다.
    const now = this.port.store.requireMember(member.id);
    return now.cli === member.cli ? member : { ...member, cli: now.cli, sessionId: now.sessionId, modelOverride: now.modelOverride, effortOverride: now.effortOverride };
  }

  /** 명부와 처음 AI 를 맞춘다. 앞 AI 의 모델·생각 깊이와 쓰지 않은 세션 번호는 새 AI 로 넘기지 않는다. 바꿨으면 true. */
  private wear(projectId: string, cli: CliProvider): boolean {
    const { store } = this.port, lead = store.getConductor(projectId), before = store.chiefCli(projectId), mark = this.marks()[projectId];
    if (before === cli && (!lead || lead.cli === cli)) return false;
    store.transaction(() => {
      store.setChiefCli(projectId, cli);
      if (lead && lead.cli !== cli) store.patchMember(lead.id, { cli, sessionId: null, modelOverride: null, effortOverride: null });
      this.mark(projectId, { auto: true, secretary: mark?.auto === true && mark.secretary });
      if (mark?.auto && mark.secretary) this.wearSecretary(projectId, before, cli);
    });
    if (lead?.cli === "gemini" && cli !== "gemini") this.port.dropGeminiRun(lead.id);
    console.log(`[ai] ${projectId}: 이 Mac 에서 쓸 수 있는 ${cli} 로 시작합니다(앞 값 ${before})`);
    return true;
  }
  /** 비서의 AI 도 고르지 않은 프로젝트면 PM 을 따라간다. 이미 세션을 연 비서는 두고, 명부는 비서의 문(secretary-gate.ts)이 맞춘다. */
  private wearSecretary(projectId: string, before: CliProvider, cli: CliProvider): void {
    const { store } = this.port, secretary = store.getSecretary(projectId), mode = store.getSecretaryMode(projectId);
    if (mode.cli === before && !secretary?.sessionId && !secretary?.paneId) store.setSecretaryMode(projectId, { cli });
  }

  /** 로그인된 AI 를 확인했다(cli-login.ts onUsable). 기다리지 않는다. */
  recheck(): void { void this.check(); }
  /** 30초 점검. 깔렸는지는 파일만 보고, 로그인은 1분에 한 번 묻는다. */
  tick(now = Date.now()): void {
    const waiting = this.waiting();
    if (!waiting.length || waiting.every(id => this.port.known(this.port.store.chiefCli(id)) === "login_needed") && now - this.checkedAt < LOGIN_CHECK_MS) return;
    this.checkedAt = now;
    void this.check(waiting);
  }
  /** 고를 수 있고 지금 AI 를 쓸 수 없는 프로젝트. */
  private waiting(): string[] {
    const { store, known } = this.port, marks = this.marks();
    // 점검마다 도는 길이라 프로젝트를 통째로 읽지 않는다(listProjects 는 프로젝트마다 조회가 스무 번 안팎이다).
    return store.db.query<{ id: string; is_hq: number }, []>("SELECT id, is_hq FROM projects WHERE archived = 0 AND runner_enabled = 1 ORDER BY is_hq DESC, created_at, rowid").all()
      .filter(({ id, is_hq }) => (!!is_hq || marks[id]?.auto === true) && aiBlocked(known(store.chiefCli(id))) && this.picks(id)).map(({ id }) => id);
  }
  private async check(ids = this.waiting()): Promise<void> {
    if (this.checking || !ids.length || this.port.closed()) return;
    this.checking = true;
    try {
      const cli = await this.pick();
      if (!cli || this.port.closed()) return;
      for (const id of ids) {
        const { store } = this.port, lead = store.getConductor(id);
        // 띄우는 중이면 다음 점검이 다시 본다.
        if (cli === store.chiefCli(id) || !this.picks(id) || lead && this.port.moving(lead.id)) continue;
        // 떠 있는 세션은 로그인을 기다리며 멈춘 것만 바꾼다. 대표가 그 터미널을 직접 쓰는 중이면 두고, 새 AI 도 로그인이 남았으면 바꿀 까닭이 없다.
        if (lead?.paneId && (!loginStopped(lead) || store.inputState(lead.id).lease || aiBlocked(this.port.known(cli)))) continue;
        if (lead?.paneId) { await this.port.reopen(lead); continue; }
        this.wear(id, cli);
        if (lead) this.port.pump(lead.id);
      }
      this.port.secretaryChanged();
    } catch (e) { console.warn("[ai] 시작할 AI 를 다시 고르지 못했습니다:", (e as Error).message); }
    finally { this.checking = false; }
  }
}
