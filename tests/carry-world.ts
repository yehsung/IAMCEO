// 비서의 AI 바뀜·되돌아옴·끊김 시험(secretary-carry-flow·secretary-cut)이 함께 쓰는 세상. 실행기는 가짜, 저장소·펌프·도구 영수증은 진짜다. 글은 지어낸 것이다.
// 가짜가 진짜와 같게 하는 것: Gemini·Codex 는 새로 띄울 때 세션 id 를 모르고 첫 글 뒤에 안다. 대화 기록(어느 대화에 어느 글이 남았나)을 세션마다 갖는다.
import { randomUUID } from "node:crypto";
import type { CliProvider, PatchMemberReq } from "../shared/types.ts";
import { CoreError } from "../server/runner/core-client.ts";
import type { SecretarySwitchAsk } from "../server/secretary-switch.ts";
import type { EnvelopeTrace } from "../server/runner/conversation-log.ts";
import { TALK_HEAD } from "../server/secretary-carry-text.ts";
import { HANDOVER_HEAD } from "../server/secretary-conversation.ts";
import { ownerSays, secretaryOn, until } from "./secretary-fixture.ts";

export const LIMIT = "⚠ You've reached your Google AI Pro quota limit. Resets tomorrow at 10:00 PM.";
interface Saved { text: string; squeezed: boolean }

export async function carryWorld(cli: CliProvider = "gemini", opts: Parameters<typeof secretaryOn>[0] = {}) {
  const t = await secretaryOn({ cli, ...opts }), S = t.secretary.id;
  /** 세션마다 그 대화에 남은 글. */
  const saved = new Map<string, Saved[]>(), logOf = (session: string) => saved.get(session) ?? saved.set(session, []).get(session)!;
  let live = t.store.requireMember(S).sessionId ?? randomUUID(), forgetful = false, skew = 0;
  const start = t.runner.start.bind(t.runner), send = t.runner.send.bind(t.runner);
  const extra = t.runner as typeof t.runner & { traceEnvelope: (m: { id: string }, marker: string) => EnvelopeTrace; usageLimitSnapshot: () => Promise<unknown> };
  t.runner.start = async (m, o) => {
    const made = await start(m, o);
    if (m.id !== S) return made;
    live = m.sessionId ?? made.sessionId;
    // 이어 연 줄 알았는데 새 대화다(agy 는 오류 없이 새로 연다).
    if (forgetful) { forgetful = false; live = randomUUID(); }
    return { ...made, sessionId: (m.sessionId ?? (m.cli === "claude" ? made.sessionId : null)) as string };
  };
  t.runner.send = async (m, text) => {
    if (m.id === S) logOf(live).push({ text, squeezed: false });
    const result = await send(m, text);
    if (m.id === S && t.store.requireMember(S).sessionId !== live) t.runner.cb({ type: "session", memberId: S, sessionId: live } as never);
    return result;
  };
  extra.traceEnvelope = (_m, marker) => {
    const log = logOf(live), i = log.findLastIndex(x => x.text.includes(marker));
    return { kept: i >= 0, compacted: i >= 0 && log.slice(i).some(x => x.squeezed) };
  };
  extra.usageLimitSnapshot = async () => ({ menu: null, state: "error" });
  const w = {
    ...t, S, me: () => t.store.requireMember(S), sent: () => t.runner.textsTo(S),
    /** 지금 AI 의 대화에 실제로 남아 있는 글. */
    knows: () => logOf(live).map(x => x.text).join("\n"),
    envelope: (id: string) => t.runner.textsTo(S).filter(x => x.includes(`#${id}`)),
    /** 진짜 도구 길로 부른다(영수증이 남는다). */
    act: (name: string, args: Record<string, unknown>) => (t.orch as never as { handleAgentOperation: Function }).handleAgentOperation(t.store.requireMember(S), name, args, { operationId: randomUUID().replaceAll("-", "") }) as Promise<{ text: string; isError?: boolean }>,
    finish: async () => { t.runner.end(S); await until(() => !t.runner.isBusy(S), "턴 끝"); },
    /** 대표가 말하고 비서가 답한다. 그 봉투를 돌려준다. */
    talk: async (text: string, reply = `${text} 알겠어요`) => {
      await until(() => !t.runner.isBusy(S), "쉼");
      const m = await ownerSays(t, text), env = t.runner.textsTo(S).findLast(x => x.includes(text))!;
      const done = await w.act("post", { kind: "진행", title: reply });
      if (done.isError) throw new Error(done.text);
      await w.finish();
      return { m, env };
    },
    change: async (patch: PatchMemberReq) => {
      for (let i = 0; ; i++) {
        try { return await t.orch.patchMemberConfig(S, patch); }
        catch (e) { if ((e as { code?: string }).code !== "cli_switch_busy" || i > 200) throw e; await Bun.sleep(20); }
      }
    },
    /** 그 턴 도중에 압축됐다. */
    squeeze: () => { const last = logOf(live).at(-1); if (last) last.squeezed = true; },
    /** 자동 전환 코드처럼 부른다: 바쁘면 다시. */
    move: async (ask: SecretarySwitchAsk) => {
      for (let i = 0; ; i++) { const result = await t.orch.switchSecretaryAi(S, ask); if (result !== "busy" || i > 100) return result; await Bun.sleep(20); }
    },
    /** 그 AI 는 뜨지 않는다. */
    dead: (cli: CliProvider) => { const up = t.runner.start; t.runner.start = async (m, o) => { if (m.cli === cli) throw new CoreError("invalid", "뜨지 않음"); return up(m, o); }; },
    loseSession: () => { const old = t.store.requireMember(S).sessionId; t.runner.sessionExists = ((m: { sessionId: string | null }) => m.sessionId !== old) as never; },
    forgetOnResume: () => { forgetful = true; },
    /** 대표가 말하고, 비서가 그 말을 받은 것까지 확인된다. */
    hears: async (text: string) => {
      const m = await ownerSays(t, text);
      await until(() => t.store.db.query("SELECT 1 FROM deliveries WHERE ref_id = ? AND status = 'delivered'").get(m.id) !== null, "받음 확인");
      return m;
    },
    limited: async () => { t.runner.fail(S, LIMIT); await until(() => t.orch.apiRecovery.usageLimited(S), "한도 보류"); },
    /** 한도가 풀리는 때가 지났다. */
    reset: async () => {
      const recovery = t.orch.apiRecovery as never as { now: () => number; lastUsageCheck: number; tick: () => Promise<void> };
      const ahead = (skew += 72 * 3_600_000);
      recovery.now = () => Date.now() + ahead; recovery.lastUsageCheck = 0;
      await recovery.tick();
    },
    lines: () => t.store.db.query<{ body: string }, [string]>("SELECT body FROM messages WHERE project_id = ? AND who = '시스템' ORDER BY rowid").all(t.project.id).map(x => x.body),
    system: () => t.store.db.query<{ text: string }, [string]>("SELECT text FROM deliveries WHERE member_id = ? AND kind = 'system' ORDER BY rowid").all(S).map(x => x.text),
  };
  return w;
}
export const carried = (envelope: string): boolean => envelope.includes(HANDOVER_HEAD) && envelope.includes(TALK_HEAD);
