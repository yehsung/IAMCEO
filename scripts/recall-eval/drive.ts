// 질문 하나를 새 프로젝트와 새 비서에게 묻고 무슨 일이 있었는지 모은다. 실제 비서(run.ts)와 흉내 비서(tests/recall-eval.test.ts)가 함께 쓴다.
import { projectFlows } from "../../server/project-flow.ts";
import type { Member } from "../../shared/types.ts";
import { handleAgentTool } from "../../server/agent-tools.ts";
import { today } from "../../server/memory-until.ts";
import type { Orchestrator } from "../../server/orchestrator.ts";
import type { Store } from "../../server/store.ts";
import type { Outcome, ToolCall } from "./judge.ts";
import type { Question, Turn } from "./questions.ts";
import { NAMES, seedWorld, type World } from "./world.ts";

export interface Stage {
  store: Store;
  orch: Orchestrator;
  /** 새 빈 폴더를 만들어 그 경로를 준다. */
  folder(name: string): string;
  cli: "gemini" | "claude" | "codex";
  /** 서버가 받은 도구 부름. handleAgentTool 을 감싸 여기에 적는다(recordTools). */
  calls: (ToolCall & { memberId: string })[];
  /** 대표의 말이 비서에게 들어간 뒤: 흉내 비서는 여기서 답하고 턴을 끝낸다. 실제 비서면 없다. */
  play?: (turn: Turn, owner: { id: string; text: string }, secretary: Member) => Promise<void>;
  /** 비서를 띄우기 바로 전(모델 정하기, 폴더 믿기). */
  prepare?: (secretary: Member, cwd: string) => void;
  /** 압축을 시키고 끝나기를 기다린다. */
  compact(secretary: Member): Promise<void>;
  waitMs: number;
}
/** 도구 부름을 적는 손. 서버에는 이것을 넘긴다. */
export function recordTools(calls: Stage["calls"]): typeof handleAgentTool {
  return (async (orch: never, member: Member, name: string, args: Record<string, unknown>) => {
    const result = await handleAgentTool(orch, member, name, args);
    calls.push({ memberId: member.id, name, args, result: result.text, error: !!result.isError });
    return result;
  }) as typeof handleAgentTool;
}

export async function until(what: string, done: () => boolean, ms: number): Promise<void> {
  for (const end = Date.now() + ms; !done(); await Bun.sleep(ms > 60_000 ? 200 : 3)) if (Date.now() > end) throw new Error(`시간 초과: ${what}`);
}
/**
 * 압축이 끝나기를 기다린다. '결과 모름'(uncertain)은 끝이 아니다: 세션 기록의 끝줄이 덜 적힌 때에 보아도 잠깐 그렇게 되고, 서버는 계속 지켜보다 끝난 것을 확인한다.
 * 그 자리에서 그만두면 압축 뒤의 답을 못 잰다. 기다린 뒤에도 그대로면 까닭과 함께 던진다.
 */
export async function compactDone(state: () => { phase: string; reason?: string | null } | null | undefined, ms: number): Promise<void> {
  await until("압축", () => ["succeeded", "failed"].includes(state()?.phase ?? ""), ms).catch(() => {});
  const last = state();
  if (last?.phase !== "succeeded") throw new Error(`압축이 끝나지 않음: ${last?.phase ?? "시작하지 않음"}${last?.reason ? ` (${last.reason})` : ""}`);
}
/** 지침에서 이 프로젝트의 사실이 든 두 대목만. 나머지는 하는 법과 보기라 자료가 아니다. */
const FACTS = /^## (?:대표 결정 기록|대표에 대해 기억하는 것)$/;
export const instructionFacts = (rules: string): string => rules.split(/\n(?=## |\n)/).filter(part => FACTS.test(part.trimStart().split("\n")[0]!)).join("\n");
/** 지난 기록을 읽어 주는 부름. 비서가 준 글을 되돌려 주는 도구의 결과는 자료가 아니다. */
const reads = (call: ToolCall): boolean => !call.error && (["recall", "board", "requests"].includes(call.name) || call.name === "remember" && call.args.action === "list");
const texts = (store: Store, sql: string, ...params: string[]): string[] => store.db.query<{ text: string }, string[]>(sql).all(...params).map(row => row.text);

export interface Played { world: World; outcome: Outcome; ms: number }
/** 프로젝트를 만들어 채우고 비서를 띄운 뒤 말을 차례로 건넨다. 끝나면 비서를 재운다. */
export async function ask(stage: Stage, question: Question, tag: string): Promise<Played> {
  const { store, orch } = stage, cwd = stage.folder(tag);
  // 대표에 대한 기억은 서버에 하나라 앞 질문의 것을 비운다.
  store.db.query("DELETE FROM owner_memories").run();
  const project = store.createProject({ name: NAMES.project, cwd }), other = store.createProject({ name: NAMES.other, cwd: stage.folder(`${tag}-app`) });
  const add = (handle: string, name: string, kind: "conductor" | "worker") => store.createMember({ projectId: project.id, handle, name, kind, cwd, status: "asleep" });
  const pm = add("lead", "총괄", "conductor"), staff = { pay: add("pay", "결제", "worker"), ui: add("ui", "화면", "worker"), ship: add("ship", "배송", "worker") };
  // 실행이 꺼진 동안 비서를 명부에만 올리고 기록을 채운다: 지침에 그 결정들이 들어간 채로 뜬다.
  await orch.setSecretaryMode(project.id, { enabled: true, cli: stage.cli });
  // 옛 프로젝트를 비서로 바꾸면 먼저 하는 제안을 꺼 둔다. 새 프로젝트의 처음 값으로 돌려 약속 챙기기도 함께 있는 비서를 잰다.
  projectFlows(store).save(project.id, { suggestions: true });
  const secretary = store.getSecretary(project.id)!, world = seedWorld(store, { projectId: project.id, otherId: other.id, secretary, pm, staff }, question.given);
  const id = secretary.id, me = () => store.requireMember(id), from = stage.calls.length;
  const idle = () => me().status === "idle" && !!me().paneId && !store.listPendingExecutions().some(run => run.memberId === id) && store.listPending(id).every(d => !d.wake);
  stage.prepare?.(secretary, cwd);
  await orch.startConductor(project.id);
  try {
    await until("비서가 뜸", idle, stage.waitMs);
    let outcome!: Outcome, ms = 0, opened = new Date(0).toISOString(), openedCall = from;
    const allAnswers: string[] = [];
    for (const turn of question.turns) {
      if (turn.before === "compact") await stage.compact(me());
      if (turn.before === "fresh") {
        opened = new Date().toISOString(); openedCall = stage.calls.length;
        await orch.freshMemberSessionV2(id, { operationId: crypto.randomUUID(), expectedSessionGeneration: store.memberRevisions(id).sessionGeneration as never });
      }
      if (turn.before) await until("다시 뜸", idle, stage.waitMs);
      if (turn.asked) { store.createMessage({ projectId: project.id, memberId: id, who: secretary.name, kind: "답변", title: turn.asked.title, body: "", choices: [...turn.asked.choices] } as never); await Bun.sleep(5); }
      const before = stage.calls.length, started = Date.now(), since = new Date(started).toISOString();
      const had = { requests: new Set(texts(store, "SELECT id AS text FROM owner_requests WHERE project_id = ?", project.id)), rules: new Set(texts(store, "SELECT id AS text FROM project_rules WHERE project_id = ?", project.id)) };
      const said = await orch.sendUserMessage(project.id, { text: turn.say });
      const spoken = () => store.listMessages(project.id, { limit: 50 }).filter(m => m.memberId === id && m.at >= since);
      if (stage.play) {
        await until("비서가 받음", () => store.listDeliveriesByRef("message", said.id, project.id).some(d => d.status === "delivered"), stage.waitMs);
        await stage.play(turn, { id: said.id, text: turn.say }, me());
      }
      await until("비서가 답함", () => spoken().length > 0 && idle(), stage.waitMs);
      ms = Date.now() - started;
      const mine = (calls: Stage["calls"]) => calls.filter(call => call.memberId === id), answers = spoken().sort((a, b) => a.at.localeCompare(b.at));
      const fresh = <T extends { id: string }>(rows: T[], old: Set<string>) => rows.filter(row => !old.has(row.id));
      const answer = answers.map(m => [m.title, m.body].filter(Boolean).join("\n")).join("\n");
      allAnswers.push(answer);
      // 이 세션이 실제로 받은 것: 지침의 결정과 기억, 넣은 글(지금 물은 말은 뺀다), 읽는 도구의 결과.
      const rules = (orch as unknown as { rulesFor(member: Member, project: unknown): string }).rulesFor(me(), store.requireProject(project.id));
      const given = [instructionFacts(rules), ...texts(store, "SELECT wire_text AS text FROM delivery_dispatches WHERE member_id = ? AND created_at >= ? ORDER BY created_at, rowid", id, opened).map(text => text.split("\n").filter(line => !line.includes(turn.say)).join("\n")),
        ...mine(stage.calls.slice(openedCall)).filter(reads).map(call => call.result)];
      outcome = {
        said: turn.say, answer, allAnswers, given, choices: answers.flatMap(m => m.choices ?? []), sources: answers.flatMap(m => m.sources ?? []),
        tools: mine(stage.calls.slice(before)), allTools: mine(stage.calls.slice(from)),
        requests: fresh(store.db.query<{ id: string; text: string }, [string]>("SELECT id, summary || char(10) || coalesce(note, '') || char(10) || quote AS text FROM owner_requests WHERE project_id = ?").all(project.id), had.requests).map(row => row.text),
        rules: fresh(store.db.query<{ id: string; text: string }, [string]>("SELECT id, text FROM project_rules WHERE project_id = ?").all(project.id), had.rules).map(row => row.text),
        schedules: texts(store, "SELECT title AS text FROM schedules WHERE project_id = ? AND state = 'active'", project.id),
        notes: texts(store, "SELECT text FROM project_notes WHERE project_id = ? AND state = 'active'", project.id),
        memories: store.db.query<{ text: string; until: string | null }, []>("SELECT text, until_date AS until FROM owner_memories WHERE state = 'active'").all().map(row => ({ ...row, ended: !!row.until && row.until < today() })),
      };
    }
    return { world, outcome, ms };
  } finally { await orch.sleepMember(id, { force: true }).catch(() => {}); }
}
