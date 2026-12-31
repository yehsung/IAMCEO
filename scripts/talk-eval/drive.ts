// 문제 하나를 새 프로젝트의 새 비서에게 묻고, 차례마다 비서가 한 말과 서버에 달라진 것을 모은다. 실제 비서(stage.ts)와 흉내 비서(tests/talk-eval.test.ts)가 함께 쓴다.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { Member } from "../../shared/types.ts";
import { handleAgentTool } from "../../server/agent-tools.ts";
import { checksBook } from "../../server/checks/book.ts";
import { newId } from "../../server/db.ts";
import { withTasks } from "../../server/flows/request-tasks.ts";
import { localAt } from "../../server/schedule-time.ts";
import { secretaryBook } from "../../server/secretary-book.ts";
import type { Store } from "../../server/store.ts";
import { instructionFacts, type Stage as RecallStage, until } from "../recall-eval/drive.ts";
import type { ToolCall } from "../recall-eval/judge.ts";
import type { Attach, Clock, Question, Turn } from "./types.ts";
import { build, type World } from "./world.ts";

export interface Stage extends Pick<RecallStage, "store" | "orch" | "folder" | "calls" | "prepare" | "waitMs"> {
  cli: "gemini" | "claude";
  /** 대표의 말이 비서에게 들어간 뒤 흉내 비서가 할 일. 실제 비서면 없다. */
  play?: (turn: number, owner: { id: string; text: string }[], secretary: Member, world: World) => Promise<void>;
  /** 비서가 CLI 자기 도구(파일 읽기, 명령)를 부른 것. 알 수 있는 실행기만 준다. */
  ownTools?: (secretary: Member) => string[];
}
export interface Plan { id: string; title: string; repeat: string; date: string | null; weekdays: number[]; monthDay: number | null; time: string; state: string }
/** 한 차례에 서버에서 달라진 것. 요청과 결재, 규칙, 기억, 예약은 문제에 적은 이름으로 부른다. */
export interface Change {
  /** 새 요청과 덧붙임에 비서가 쓴 글(요약과 맥락). */
  created: string[]; amended: { key: string; note: string }[]; cancelled: string[];
  /** 보류한 일과 다시 시작한 일. key 는 문제에 적은 이름이고, 이번에 새로 적은 일이면 비어 있다. 앞서 들은 기록(--rejudge)에는 없다. */
  held?: { key: string; text: string; why: string }[]; resumed?: string[];
  answered: Record<string, { choice: string | null; note: string; items: Record<string, string>; by: string }>;
  planned: Plan[]; unplanned: string[]; replanned: Record<string, Plan>;
  rules: string[]; kept: string[]; gone: string[]; forgot: number; offered: boolean;
}
export interface Heard { /** 비서가 이 차례에 대표에게 한 말들. */ said: string[]; choices: string[]; owner: string; tools: ToolCall[]; change: Change; /** 비서가 받은 자료(지침의 기록, 판 요약, 이어받기, 소식, 읽은 결과). */ given: string[]; own: string[]; news: boolean; ms: number; /** 말한 날. 예약한 날을 견준다. */ date: string }

const rows = <T>(store: Store, sql: string, ...params: string[]): T[] => store.db.query<T, string[]>(sql).all(...params);
const PLAN = "SELECT id, title, repeat, local_date AS date, weekdays_json, month_day AS monthDay, local_time AS time, state FROM schedules WHERE project_id = ?";
interface Shot { requests: Map<string, string>; work: Map<string, Work>; decisions: Map<string, string>; plans: Map<string, Plan>; rules: Map<string, string>; kept: Map<string, string>; cuts: number }
/** 화면의 줄 하나(나눈 일, 나누지 않았으면 요청)가 지금 어디에 있는가. 앱과 같은 판정(request-tasks.ts)으로 읽는다. */
interface Work { requestId: string; text: string; at: "보류" | "막힘" | "그 밖"; why: string }
function workOf(store: Store, projectId: string): Map<string, Work> {
  return new Map(secretaryBook(store).list(projectId, 0).open.map(request => withTasks(store, request)).flatMap(({ id, summary, quote, stage, hold, tasks }): [string, Work][] => tasks?.length
    ? tasks.map(task => [task.id, { requestId: id, text: `${task.text}\n${checksBook(store).quoteOf(checksBook(store).item(task.id)!) ?? ""}`, at: task.hold ? "보류" : task.blocked ? "막힘" : "그 밖", why: task.hold?.text ?? "" }])
    : [[id, { requestId: id, text: `${summary}\n${quote}`, at: hold ? "보류" : stage === "blocked" ? "막힘" : "그 밖", why: hold?.text ?? "" }]]));
}
function shot(store: Store, projectId: string): Shot {
  const map = <T extends { id: string }, V>(list: T[], of: (row: T) => V) => new Map(list.map(row => [row.id, of(row)]));
  const plans = rows<Omit<Plan, "weekdays"> & { weekdays_json: string | null }>(store, PLAN, projectId);
  return {
    requests: map(rows<{ id: string; stage: string }>(store, "SELECT id, stage FROM owner_requests WHERE project_id = ?", projectId), row => row.stage),
    work: workOf(store, projectId),
    decisions: map(rows<{ id: string; now: string }>(store, "SELECT id, status || coalesce(choice, '') || coalesce(note, '') || coalesce(items_json, '') || coalesce(provisional_json, '') AS now FROM decisions WHERE project_id = ?", projectId), row => row.now),
    plans: map(plans.filter(row => row.state === "active").map(({ weekdays_json, ...row }) => ({ ...row, weekdays: JSON.parse(weekdays_json ?? "[]") as number[] })), row => row),
    rules: map(rows<{ id: string; text: string }>(store, "SELECT id, text FROM project_rules WHERE project_id = ? AND removed_at IS NULL", projectId), row => row.text),
    kept: map([...rows<{ id: string; text: string }>(store, "SELECT id, text FROM project_notes WHERE project_id = ? AND state = 'active'", projectId), ...rows<{ id: string; text: string }>(store, "SELECT id, text FROM owner_memories WHERE state = 'active'")], row => row.text),
    cuts: rows(store, "SELECT id FROM messages WHERE project_id = ? AND recall_cuts_json IS NOT NULL", projectId).length,
  };
}
const bare = (id: unknown): string => String(id ?? "").trim().replace(/^#/, "");
function diff(store: Store, world: World, before: Shot, after: Shot, tools: readonly ToolCall[]): Change {
  const name = (id: string) => [...world.ids].find(([, value]) => value === id)?.[0] ?? id;
  const fresh = (old: Map<string, unknown>, now: Map<string, unknown>) => [...now.keys()].filter(id => !old.has(id)), lost = (old: Map<string, unknown>, now: Map<string, unknown>) => fresh(now, old).map(name);
  const done = tools.filter(tool => !tool.error), made = fresh(before.requests, after.requests);
  for (const id of made) world.ids.set(`new${[...world.ids.keys()].filter(key => /^new\d+$/.test(key)).length + 1}`, id);
  const answered: Change["answered"] = {};
  for (const [id, now] of after.decisions) if (before.decisions.has(id) && before.decisions.get(id) !== now) {
    const card = store.requireDecision(id);
    // '내가 정할 때까지 두라'(hold)는 답이 아니다. 카드가 열린 채로 남는다.
    if (card.status === "open" && !card.choice && !card.note && !card.items?.some(item => item.answer)) continue;
    answered[name(id)] = { choice: card.choice ?? null, note: card.note ?? "", by: card.answeredBy ?? "", items: Object.fromEntries((card.items ?? []).filter(item => item.answer).map(item => [item.id, item.answer!.choice ?? `메모: ${item.answer!.note ?? ""}`])) };
  }
  const known = (id: string) => [...world.ids].find(([, value]) => value === id)?.[0] ?? "", resumes = new Set(done.filter(tool => tool.name === "request" && tool.args.action === "resume").map(tool => bare(tool.args.request_id)));
  const work = [...after.work].map(([id, now]) => ({ id, now, was: before.work.get(id)?.at ?? "그 밖" }));
  const plans = [...after.plans.values()], moved = plans.filter(plan => { const old = before.plans.get(plan.id); return old && JSON.stringify(old) !== JSON.stringify(plan); });
  return {
    created: made.map(id => { const row = rows<{ text: string }>(store, "SELECT summary || char(10) || coalesce(note, '') AS text FROM owner_requests WHERE id = ?", id)[0]!; return row.text; }),
    amended: done.filter(tool => tool.name === "request" && tool.args.action === "amend").map(tool => ({ key: name(bare(tool.args.request_id)), note: String(tool.args.note ?? "") })),
    cancelled: [...after.requests].filter(([id, stage]) => stage === "dropped" && before.requests.get(id) !== "dropped").map(([id]) => name(id)),
    held: work.filter(({ now, was }) => now.at === "보류" && was !== "보류").map(({ id, now }) => ({ key: known(id), text: now.text, why: now.why })),
    // 막힌 일은 PM 이 다시 맡겨도 풀린다. 비서가 다시 시작시킨 것만 센다.
    resumed: work.filter(({ now, was }) => now.at === "그 밖" && (was === "보류" || was === "막힘" && resumes.has(now.requestId))).map(({ id }) => name(id)),
    answered,
    planned: plans.filter(plan => !before.plans.has(plan.id)), unplanned: lost(before.plans, after.plans), replanned: Object.fromEntries(moved.map(plan => [name(plan.id), plan])),
    rules: fresh(before.rules, after.rules).map(id => after.rules.get(id)!), kept: [...fresh(before.kept, after.kept).map(id => after.kept.get(id)!), ...[...after.kept].filter(([id, text]) => before.kept.has(id) && before.kept.get(id) !== text).map(([, text]) => text)],
    gone: [...lost(before.rules, after.rules), ...lost(before.kept, after.kept)], forgot: after.cuts - before.cuts,
    offered: done.some(tool => tool.name === "schedule" && tool.args.action === "offer"),
  };
}

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const clock: Clock = {
  day: n => { const at = new Date(Date.now() + n * 86_400_000); return `${at.getMonth() + 1}월 ${at.getDate()}일`; },
  past: () => { const hour = new Date().getHours() - 2; return hour < 0 ? "어제 오후 3시" : `오늘 ${hour < 12 ? "오전" : "오후"} ${hour % 12 || 12}시`; },
};
export const today = (): string => localAt(Date.now(), zone).date;
export const wordsOf = (turn: Pick<Turn, "say">): string[] => turn.say === undefined ? [] : typeof turn.say === "function" ? [turn.say(clock)] : typeof turn.say === "string" ? [turn.say] : [...turn.say];

/** 진짜 사진만 한 크기의 그림(얼룩무늬). 너무 작은 파일이면 비서가 깨진 파일로 여긴다. */
function picture(): Buffer {
  const crc = (data: Buffer) => { const out = Buffer.alloc(4); out.writeUInt32BE(Bun.hash.crc32(data)); return out; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4); size.writeUInt32BE(data.length); return Buffer.concat([size, body, crc(body)]); };
  const wide = 320, high = 240, line = wide * 3 + 1, head = Buffer.alloc(13), pixels = Buffer.alloc(line * high);
  head.writeUInt32BE(wide, 0); head.writeUInt32BE(high, 4); head.set([8, 2, 0, 0, 0], 8);
  for (let i = 0; i < pixels.length; i++) pixels[i] = i % line ? 150 + (i * 7919 >> 5) % 60 : 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
function attach(store: Store, dir: string, file: Attach): string {
  mkdirSync(dir, { recursive: true });
  const id = newId("att_"), path = join(dir, `${id}-${file.name}`), data = file.text === undefined ? picture() : Buffer.from(file.text), mime = file.text === undefined ? "image/png" : file.name.endsWith(".csv") ? "text/csv" : "text/plain";
  writeFileSync(path, data);
  return store.createAttachment({ id, name: file.name, mime, size: data.length, path }).id;
}

/** 단추를 모르는 옛 앱에 보이려고 서버가 붙이는 줄('고를 것: 네 · 아니요')을 뺀다. 지금 앱에는 단추만 보인다. */
const withoutChoices = (text: string, choices: readonly string[]): string => choices.length ? text.split("\n").filter(line => !line.includes(choices.join(" · "))).join("\n") : text;

export interface Played { heard: Heard[]; error?: string }
/** 문제를 끝까지 돈다. 받고도 답하지 않으면 그 차례까지의 것과 함께 error 를 준다. */
export async function play(stage: Stage, question: Question, tag: string): Promise<Played> {
  const { store, orch } = stage, cwd = stage.folder(tag), world = await build(store, orch, stage.cli, cwd, question.scene), id = world.secretary.id, me = () => store.requireMember(id);
  const idle = () => me().status === "idle" && !!me().paneId && !store.listPendingExecutions().some(run => run.memberId === id) && store.listPending(id).every(d => !d.wake);
  /** 잠깐 쉬는 것은 끝이 아니다: 두 번 이어서 쉬어야 끝난 것으로 본다. */
  const settled = async (what: string, done: () => boolean) => { for (;;) { await until(what, () => done() && idle(), stage.waitMs); await Bun.sleep(stage.play ? 5 : 1_200); if (done() && idle()) return; } };
  stage.prepare?.(world.secretary, cwd);
  await orch.startConductor(world.projectId);
  const heard: Heard[] = [];
  try {
    await settled("비서가 뜸", () => true);
    for (const [n, turn] of question.turns.entries()) {
      const from = stage.calls.length, own = stage.ownTools?.(me()).length ?? 0, before = shot(store, world.projectId), started = Date.now(), since = new Date(started).toISOString(), words = wordsOf(turn);
      for (const item of turn.news ?? []) {
        const told = await handleAgentTool(orch as never, store.requireMember(world.pm.id), "owner_notify", { kind: item.kind, title: item.title, ...(item.body ? { body: item.body } : {}), ...(item.req ? { request_id: world.ids.get(item.req) } : {}), ...(item.kind === "알림" ? { urgent: true } : {}) });
        if (told.isError) throw new Error(`소식을 넣지 못함: ${told.text}`);
      }
      const files = (turn.files ?? []).map(file => attach(store, join(cwd, ".uploads"), file)), sent: { id: string; text: string }[] = [];
      for (const [i, text] of (words.length ? words : files.length ? [""] : []).entries()) {
        if (i) await Bun.sleep(stage.play ? 2 : 900);
        sent.push({ id: (await orch.sendUserMessage(world.projectId, { text, ...(i || !files.length ? {} : { attachmentIds: files }) })).id, text });
      }
      const mineOnly = () => store.listMessages(world.projectId, { limit: 60 }).filter(m => m.memberId === id && m.at >= since && (m.channel ?? null) !== "team");
      const taken = () => sent.every(m => store.listDeliveriesByRef("message", m.id, world.projectId).some(d => d.memberId === id && d.status === "delivered"));
      const told = () => !turn.news?.length || rows(store, "SELECT id FROM owner_digests WHERE project_id = ? AND state = 'open' AND EXISTS (SELECT 1 FROM owner_digest_items i WHERE i.digest_id = owner_digests.id)", world.projectId).length === 0;
      let error: string | undefined;
      try {
        await until("비서가 받음", () => taken() && told(), stage.waitMs);
        await stage.play?.(n, sent, me(), world);
        await settled("비서가 답함", () => sent.length === 0 || mineOnly().length > 0);
      } catch (e) { error = (e as Error).message; if (!error.startsWith("시간 초과: 비서가 답함") || me().lastError) throw e; }
      const answers = mineOnly().sort((a, b) => a.at.localeCompare(b.at)), tools = stage.calls.slice(from).filter(call => call.memberId === id), text = words.join("\n");
      const rules = (orch as unknown as { rulesFor(member: Member, project: unknown): string }).rulesFor(me(), store.requireProject(world.projectId));
      heard.push({
        said: answers.map(m => withoutChoices([m.title, m.body].filter(Boolean).join("\n"), m.choices ?? [])), choices: answers.flatMap(m => m.choices ?? []), owner: text, tools: tools.map(({ name, args, result, error }) => ({ name, args, result, error })),
        change: diff(store, world, before, shot(store, world.projectId), tools), ms: Date.now() - started, date: localAt(started, zone).date, news: !!turn.news?.length, own: stage.ownTools?.(me()).slice(own) ?? [],
        given: [instructionFacts(rules), ...rows<{ text: string }>(store, "SELECT wire_text AS text FROM delivery_dispatches WHERE member_id = ? ORDER BY created_at, rowid", id).map(row => row.text), ...stage.calls.filter(call => call.memberId === id && !call.error && ["recall", "board", "requests", "schedule"].includes(call.name)).map(call => call.result)],
      });
      if (error) return { heard, error: "답이 없음" };
    }
    return { heard };
  } finally { await orch.sleepMember(id, { force: true }).catch(() => {}); }
}
