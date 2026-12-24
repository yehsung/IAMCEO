// AI 없이 도는 흉내 비서. 저장소와 전달, 도구는 진짜이고 실행기만 가짜다. 비서는 질문에 적힌 맞는 대답(questions.ts 의 play)을 그대로 한다.
// 질문이 풀 수 있는 것인지와 서버가 제대로 적고 가리고 막는지를 본다(tests/recall-eval.test.ts, run.sh --rehearse).
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Backend } from "../../shared/types.ts";
import { listAgentTools } from "../../server/agent-tools.ts";
import { Bus } from "../../server/bus.ts";
import { loadConfig, updateConfigFile } from "../../server/config.ts";
import { openDb } from "../../server/db.ts";
import { Orchestrator, type AgentToolsImpl } from "../../server/orchestrator.ts";
import type { Runner, RunnerEvent, RunnerMember, SendResult } from "../../server/runner/types.ts";
import { Store } from "../../server/store.ts";
import { recordTools, type Stage } from "./drive.ts";
import type { Hands } from "./questions.ts";

/** 받은 글을 삼키고 end 를 부를 때까지 일하는 중으로 있는 실행기. */
class QuietRunner implements Runner {
  readonly kind: Backend = "core";
  readonly interjects = false;
  private busy = new Set<string>();
  private listeners: ((e: RunnerEvent) => void)[] = [];
  constructor(private readonly store: () => Store) {}
  async available() { return { ok: true }; }
  async start(m: RunnerMember) { return { sessionId: m.sessionId ?? randomUUID(), paneId: `quiet-${m.id}` }; }
  sessionExists() { return true; }
  async send(m: RunnerMember, text: string): Promise<SendResult> { this.busy.add(m.id); return quietReceipt(this.store(), m.id, text); }
  isBusy(id: string) { return this.busy.has(id); }
  async compact(): Promise<SendResult> { return { ok: true, started: false }; }
  async setParallel(): Promise<SendResult> { return { ok: true }; }
  async interrupt(m: RunnerMember) { setTimeout(() => this.end(m.id), 0); }
  async stop(m: RunnerMember) { this.busy.delete(m.id); }
  async screen() { return ""; }
  on(cb: (e: RunnerEvent) => void) { this.listeners.push(cb); }
  async shutdown() {}
  tell(event: RunnerEvent) { for (const listener of this.listeners) listener(event); }
  end(memberId: string) { this.busy.delete(memberId); this.tell({ type: "turn_end", memberId, finalText: "", isError: false }); }
}
/** 글이 들어갔다는 답. 총괄과 팀장은 실제 비서로 돌릴 때도 이것으로 받는다(run.ts). */
export function quietReceipt(store: Store, memberId: string, text: string): SendResult {
  const dispatch = store.listDispatches(memberId).find(d => d.wireText === text && d.transportState === "write_started");
  return { ok: true, ...(dispatch ? { receipt: { dispatchId: dispatch.dispatchId, receivedAt: new Date().toISOString(), source: "transport" as const } } : {}) };
}

/** root 는 비어 있는 임시 폴더다. 다 쓰면 close 를 부른다. */
export function rehearsal(root: string): { stage: Stage; close(): Promise<void> } {
  const home = join(root, "home"), work = join(root, "work"), env = { IAMCEO_HOME: home, IAMCEO_PORT: "0" };
  for (const dir of [home, work]) mkdirSync(dir, { recursive: true });
  updateConfigFile({ accessCode: "code", hosts: ["127.0.0.1"], claudeBin: "/usr/bin/false" }, env);
  const config = loadConfig(env), db = openDb(config.dbPath), store: Store = new Store(db, new Bus()), runner = new QuietRunner(() => store), calls: Stage["calls"] = [], tool = recordTools(calls);
  store.patchSettings({ backend: "core" });
  const orch = new Orchestrator({ config, store, runners: new Map<Backend, Runner>([["core", runner]]), agentTools: { listAgentTools, handleAgentTool: tool } as AgentToolsImpl, timings: { tickMs: 60_000, retryMs: 10, inputBusyRetryMs: 10, secretaryChat: { gatherMs: 0, prepTurn: false } } } as ConstructorParameters<typeof Orchestrator>[0]);
  const stage: Stage = {
    store, orch, calls, cli: "gemini", waitMs: 10_000,
    folder: name => { const path = join(work, name); mkdirSync(path, { recursive: true }); return path; },
    // 서버가 압축을 시킨 뒤 실행기가 끝났다고 알린 것과 같은 신호.
    compact: async secretary => {
      const state = store.ensureContextState(secretary.id);
      store.saveContextState({ ...state, compaction: { ...state.compaction, id: "cmp_eval", trigger: "manual", phase: "succeeded" } as never });
      runner.tell({ type: "compacted", memberId: secretary.id, runId: "cmp_eval" } as never);
      await Bun.sleep(20);
    },
    play: async (turn, owner, secretary) => {
      let last = "";
      const call = (name: string, args: Record<string, unknown>) => tool(orch as never, store.requireMember(secretary.id), name, args);
      const use = async (name: string, args: Record<string, unknown>) => { const r = await call(name, args); if (r.isError) throw new Error(`${name}: ${r.text}`); return r.text; };
      const hands: Hands = {
        owner, use,
        recall: async (...words) => last = await use("recall", { words }),
        recallBy: async args => last = await use("recall", args),
        key: part => { const line = last.split("\n").find(each => each.includes(part) && /k[0-9a-f]{8}$/.test(each)); if (!line) throw new Error(`찾은 것에 없음: ${part}\n${last}`); return line.match(/k[0-9a-f]{8}$/)![0]; },
        post: async (title, keys, choices) => { await use("post", { kind: "알림", title, ...(keys?.length ? { sources: keys } : {}), ...(choices ? { choices } : {}) }); },
        refused: async (name, args) => { const r = await call(name, args); if (!r.isError) throw new Error(`받으면 안 되는 부름을 받음: ${name} ${JSON.stringify(args)}`); },
      };
      try { await turn.play(hands); } finally { runner.end(secretary.id); }
    },
  };
  return { stage, close: async () => { await orch.shutdown(); db.close(); } };
}
