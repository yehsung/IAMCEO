// 0.3.4: 화면 카드를 여는 쪽. CLI 가 확인 창 앞에 5초 넘게 서 있는데 훅 카드가 없으면(훅 없이 띄운 세션, 다른 CLI, 질문·계획 창, 훅 시간이 지난 뒤)
// 터미널 화면을 읽어 도구 승인 카드로 띄운다. 카드의 글·저장·답 검사는 tool-permission.ts, 화면 판독과 키 보내기는 runner/core.ts 가 한다.
//
// 막힘은 상태가 바뀔 때만 알려 오므로(한 창에 답하면 막힌 채로 다음 창이 뜨기도 한다) 막혀 있는 팀장만 골라 다시 읽는다.
import type { Member } from "../shared/types.ts";
import type { RunnerScreenPrompt } from "./runner/types.ts";
import type { ScreenPromptOutcome, ScreenPromptReply, ToolPermissions } from "./tool-permission.ts";

export interface ScreenPromptDeps {
  member(memberId: string): Member | null;
  cards: Pick<ToolPermissions, "openScreenPrompt" | "closeScreenPrompt" | "screenPrompt" | "covers">;
  /** 지금의 확인 창. 실행기가 화면을 읽지 못하는 종류면 null. 읽다가 실패하면 던진다(아는 것을 바꾸지 않는다). */
  read(member: Member): Promise<RunnerScreenPrompt | null>;
  answer(memberId: string, fingerprint: string, reply: ScreenPromptReply): Promise<ScreenPromptOutcome>;
  /** 카드로 올릴 수 없는 창이다. 터미널에서 답하라고 알린다. open() 이 false 를 돌려준 때는 부르는 쪽이 알리므로 부르지 않는다. */
  guide(member: Member): void;
  /** 같은 창이 이만큼 이어져야 카드를 연다. */
  settleMs: number;
  sweepMs?: number;
}
interface Watch {
  /** 마지막으로 읽은 창과 그 창을 처음 본 때. */
  seen: { fingerprint: string; at: number } | null;
  reading: Promise<boolean> | null;
  /** 막혀 있는데 창이 읽히지 않은 횟수(잇따라). */
  missing: number;
  /** 카드 없이, 한 창이 충분히 이어지지도 못한 채 창이 바뀐 횟수. */
  changes: number;
  /** 이때부터 카드로 못 올리는 창의 안내를 여기서 낸다. 그 전에는 막힘 알림(open 을 부르는 쪽)이 알린다. */
  guideFrom: number;
  /** 지난 실행부터 막혀 있던 팀장의 첫 창이다(이미 알렸다). */
  recalled: boolean;
  /** 터미널에서 답하라고 이미 알린 창(지문, 또는 여러 개 고르는 창·계속 바뀌는 창). */
  guided: string | null;
}
/** 창이 이만큼 이어서 바뀌면 카드로 붙잡을 수 없는 창으로 보고 터미널로 안내한다. */
const MAX_CHANGES = 5;
/** 다른 길이 있는 막힘(폴더 신뢰·로그인·사용 한도). 화면 카드를 만들지 않는다. */
const ELSEWHERE = new Set(["setup", "usage_limit"]);

export class ScreenPrompts {
  private readonly watches = new Map<string, Watch>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  constructor(private readonly deps: ScreenPromptDeps) {}

  /** 팀장이 막혔다. 풀릴 때까지 지켜본다. recalled: 이번 실행 전부터 막혀 있었다. */
  blocked(memberId: string, recalled = false): void {
    if (this.disposed || this.watches.has(memberId)) return;
    this.watches.set(memberId, { seen: null, reading: null, missing: 0, changes: 0, guideFrom: Date.now() + this.deps.settleMs + 3_000, recalled, guided: null });
    this.timer ??= setInterval(() => this.sweep(), this.deps.sweepMs ?? 1_500);
    this.timer.unref?.();
    void this.look(memberId, false);
  }

  /** 막힌 지 충분히 지났다(막힘 알림의 때). 지금 창을 카드로 연다. 카드가 있으면 true. */
  open(memberId: string): Promise<boolean> {
    this.blocked(memberId);
    const watch = this.watches.get(memberId);
    return this.look(memberId, true).finally(() => { if (watch) { watch.guideFrom = 0; watch.recalled = false; } });
  }

  private sweep(): void {
    for (const id of [...this.watches.keys()]) void this.look(id, false);
    if (!this.watches.size && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  private async look(memberId: string, now: boolean): Promise<boolean> {
    const watch = this.watches.get(memberId);
    if (!watch) return false;
    // 도는 읽기가 있으면 그 뒤에 한 번 더 본다(지금 열어야 할 때만).
    if (watch.reading) { const open = await watch.reading; return open || !now || this.watches.get(memberId) !== watch ? open : this.look(memberId, true); }
    const task = this.readOnce(memberId, watch, now).catch(() => !!this.deps.cards.screenPrompt(memberId));
    watch.reading = task;
    try { return await task; } finally { if (watch.reading === task) watch.reading = null; }
  }

  private async readOnce(memberId: string, watch: Watch, now: boolean): Promise<boolean> {
    const { cards } = this.deps;
    const before = this.deps.member(memberId);
    // 막힘이 풀린 카드는 상태 관측(ToolPermissions.memberStatus)이 닫는다.
    if (before?.status !== "blocked") { this.watches.delete(memberId); return false; }
    if (ELSEWHERE.has(before.blockedReason ?? "")) { watch.seen = null; cards.closeScreenPrompt(memberId, "changed"); return false; }
    const prompt = await this.deps.read(before);
    const member = this.deps.member(memberId);
    if (this.disposed || this.watches.get(memberId) !== watch || member?.status !== "blocked") return false;
    if (!prompt) {
      watch.seen = null;
      // 다시 그리는 사이의 한 번은 넘긴다.
      if (++watch.missing >= 2) cards.closeScreenPrompt(memberId, "closed");
      return !!cards.screenPrompt(memberId);
    }
    watch.missing = 0;
    const { fingerprint, dialog } = prompt;
    if (watch.seen?.fingerprint !== fingerprint) {
      if (watch.seen) watch.changes++;
      watch.seen = { fingerprint, at: Date.now() };
    }
    const settled = Date.now() - watch.seen.at >= this.deps.settleMs;
    if (settled) watch.changes = 0;
    const open = cards.screenPrompt(memberId);
    if (open?.fingerprint === fingerprint) return true;
    if (open) cards.closeScreenPrompt(memberId, "changed");
    // 계속 바뀌는 창은 카드가 열리자마자 닫힌다. 조용히 멈춰 있지 않게 한 번 알린다.
    if (watch.changes >= MAX_CHANGES) return this.toTerminal(member, watch, "changing", now);
    if (!now && !settled) return false;
    // 여러 개 고르는 창은 Enter 가 체크만 바꾼다. 키를 보낼 수 없는 터미널에는 카드로 답해도 닿지 않는다.
    if (dialog.multi || prompt.answerable === false) return this.toTerminal(member, watch, dialog.multi ? "multi" : fingerprint, now);
    const input = dialog.rows.find(row => row.input);
    return !!cards.openScreenPrompt(member, {
      fingerprint, screenText: dialog.text,
      // 글을 적는 줄은 단추로 내지 않는다: 글 답(메모)이 그 줄로 간다.
      options: dialog.rows.filter(row => !row.input).map(({ n, label, persistent }) => ({ n, label, persistent })),
      acceptsText: !dialog.rows.length || !!input,
      tool: dialog.tool, command: dialog.command, readings: dialog.readings, likely: dialog.likely, path: dialog.path, description: dialog.description, cwd: member.cwd,
      truncated: dialog.truncated, closesInSec: dialog.closesInSec, denyOptions: dialog.rows.filter(row => row.deny).map(row => row.n),
      answer: async (reply, expected) => {
        const outcome = await this.deps.answer(memberId, expected, reply);
        // 결과를 모른다는 알림이 이미 '터미널을 확인하라'고 한다.
        if (outcome === "unclear") watch.guided = expected;
        return outcome;
      },
    });
  }

  /** 카드 대신 터미널로 안내한다. 같은 창은 한 번만. 늘 false(카드 없음). */
  private toTerminal(member: Member, watch: Watch, what: string, now: boolean): false {
    // 훅 카드가 열려 있거나 방금 답했으면 다음 점검에서 다시 본다.
    if (!now && (Date.now() < watch.guideFrom || watch.guided === what || this.deps.cards.covers(member.id))) return false;
    if (!now && !watch.recalled) this.deps.guide(member);
    watch.guided = what; watch.recalled = false;
    return false;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.watches.clear();
  }
}
