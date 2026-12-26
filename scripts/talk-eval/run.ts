// run.sh 가 부른다. 쓰는 법과 지키는 것은 run.sh 머리말에 있다.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Heard, Played } from "./drive.ts";
import { judge } from "./judge.ts";
import { keyOf, type Line, readLines, score, type Set_, type ToneLine, type TurnLine } from "./score.ts";
import { GROUPS, type Question } from "./types.ts";

const repo = resolve(import.meta.dir, "../..");
function stop(why: string): never { console.error(why); process.exit(2); }
const { values: opt } = (() => {
  try {
    return parseArgs({ args: process.argv.slice(2), options: {
      yes: { type: "boolean" }, tone: { type: "boolean" }, report: { type: "boolean" }, rejudge: { type: "boolean" }, all: { type: "boolean" }, "held-out": { type: "boolean" }, "held-out-2": { type: "boolean" }, cli: { type: "string", default: "gemini" }, model: { type: "string", default: "" }, effort: { type: "string", default: "" },
      rounds: { type: "string", default: "1" }, group: { type: "string", default: "" }, only: { type: "string", default: "" }, shard: { type: "string", default: "1/1" }, name: { type: "string", default: "base" }, "judge-model": { type: "string", default: "sonnet" },
    } });
  } catch (e) { return stop((e as Error).message); }
})();
const cli = opt.cli === "gemini" || opt.cli === "claude" ? opt.cli : stop(`--cli 는 gemini 나 claude 입니다: ${opt.cli}`), rounds = Number(opt.rounds), set: Set_ = opt["held-out-2"] ? "held-out-2" : opt["held-out"] ? "held-out" : "dev", hidden = set !== "dev";
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) stop("--rounds 는 1~10 입니다");
const [part, parts] = (/^(\d+)\/(\d+)$/.exec(opt.shard)?.slice(1).map(Number) ?? []) as [number?, number?];
if (!part || !parts || part > parts) stop("--shard 는 1/3 처럼 적습니다");
if (!/^[\w-]+$/.test(opt.name)) stop("--name 은 영문과 숫자, - 만 씁니다");
const QUESTIONS: readonly Question[] = set === "held-out-2" ? (await import("./held-out-2.ts")).HELD_OUT_2 : hidden ? (await import("./held-out.ts")).HELD_OUT : (await import("./questions.ts")).QUESTIONS;
const groups = opt.group.split(",").filter(Boolean), only = opt.only.split(",").filter(Boolean), unknown = groups.filter(group => !(group in GROUPS));
if (unknown.length) stop(`없는 갈래: ${unknown.join(", ")}. ${Object.keys(GROUPS).join(", ")}`);
if (hidden && only.length) stop("끝까지 보지 않는 문제는 골라서 돌리지 않습니다");
const missing = only.filter(id => !QUESTIONS.some(q => q.id === id));
if (missing.length) stop(`없는 문제: ${missing.join(", ")}`);
const run = { cli, model: [opt.model || "기본", opt.effort].filter(Boolean).join("/") }, dir = join(repo, ".tmp/talk-eval"), out = join(dir, `${opt.name}${hidden ? `.${set}` : ""}.jsonl`), toneOut = out.replace(/\.jsonl$/, ".tone.jsonl"), heardOut = out.replace(/\.jsonl$/, ".heard.jsonl");
mkdirSync(dir, { recursive: true });
const read = <T>(path: string): T[] => existsSync(path) ? readLines<T>(readFileSync(path, "utf8")) : [];
const wanted = QUESTIONS.filter(q => (!groups.length || groups.includes(q.group)) && (!only.length || only.includes(q.id)));
const plan = Array.from({ length: rounds }, (_, i) => i + 1).flatMap(round => wanted.map(q => ({ q, round, key: keyOf(q, { ...run, round }) }))), keys = new Set(plan.map(each => each.key));
const lines = (): Line[] => read<Line>(out).filter(line => keys.has(line.key));

const short = (text: string, max = 400): string => { const flat = text.replace(/\s*\n\s*/g, " ⏎ "); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };
function show(line: Line): void {
  console.log(`\n${line.wrong.length ? "틀림" : line.style.length ? "말투" : "맞음"}  ${line.id}  ${(line.ms / 1000).toFixed(1)}초${line.round > 1 ? `  ${line.round}바퀴` : ""}`);
  for (const turn of line.turns) {
    for (const news of turn.news ?? []) console.log(`  소식 ${short(news)}`);
    if (turn.owner || turn.files?.length) console.log(`  대표 ${short([turn.owner, ...(turn.files ?? []).map(name => `[첨부 ${name}]`)].filter(Boolean).join(" "))}`);
    console.log(`  비서 ${short(turn.said.join(" // ") || "(말하지 않음)")}${turn.choices.length ? ` [${turn.choices.join(" / ")}]` : ""}`);
    for (const tool of turn.tools) console.log(`       ${short(tool, 260)}`);
    for (const wrong of turn.wrong) console.log(`    ✗ ${wrong}`);
    for (const style of turn.style) console.log(`    · ${style}`);
  }
}
/** 결과를 보이고 종료 코드를 준다. 끝까지 보지 않는 문제는 센 것만 보인다. */
function report(): number {
  const all = lines(), tones = read<ToneLine>(toneOut);
  if (!hidden) for (const line of all) if (opt.all || line.wrong.length) show(line);
  console.log(`\n${run.cli} · ${run.model} · ${hidden ? `끝까지 보지 않는 문제${set === "held-out-2" ? "(둘째 벌)" : ""}` : "고칠 때 보는 문제"} · ${out}`);
  const point = (n: number | null) => n === null ? "-" : n.toFixed(1);
  for (const row of score(all, tones)) console.log(`${row.right}/${row.all}`.padStart(8), `${row.all ? Math.round(row.right / row.all * 100) : 0}%`.padStart(5), ` 말하기 규칙 ${row.mannerly}/${row.all}  말투 ${point(row.tone)}  자연스러움 ${point(row.natural)}  ${row.name}`);
  const ms = all.flatMap(line => line.turns.map(turn => turn.ms)).sort((a, b) => a - b);
  if (ms.length) console.log(`답이 끝나기까지 가운데 값 ${(ms[Math.floor(ms.length / 2)]! / 1000).toFixed(1)}초, 느린 열에 하나 ${(ms[Math.floor(ms.length * 0.9)]! / 1000).toFixed(1)}초`);
  const left = keys.size - new Set(all.map(line => line.key)).size;
  if (left) console.log(`아직 돌지 않은 문제 ${left}개`);
  return left ? 3 : 0;
}
/** 들은 것을 채점해 한 줄로 만든다. */
function mark(q: Question, key: string, round: number, { heard, error }: Played): Line {
  const turns = heard.map((each: Heard, n): TurnLine => {
    const turn = q.turns[n]!, { wrong, style } = judge(turn.want, each);
    return { owner: each.owner, ...(turn.files ? { files: turn.files.map(file => file.name) } : {}), ...(turn.news ? { news: turn.news.map(news => [`${news.kind}: ${news.title}`, news.body].filter(Boolean).join(" ")) } : {}), said: each.said, choices: each.choices, tools: each.tools.map(tool => `${tool.name} ${JSON.stringify(tool.args)}${tool.error ? ` → 거절: ${tool.result.slice(0, 200)}` : ""}`), change: each.change, wrong, style, ms: each.ms };
  });
  return { key, id: q.id, group: q.group, set, round, ...run, wrong: [...turns.flatMap(turn => turn.wrong), ...(error && !turns.some(turn => turn.wrong.includes(error)) ? [error] : [])], style: [...new Set(turns.flatMap(turn => turn.style))], ms: turns.reduce((sum, turn) => sum + turn.ms, 0), turns };
}
if (opt.rejudge) {
  const kept = new Map(read<Played & { key: string }>(heardOut).map(each => [each.key, each])), planned = new Map(plan.map(each => [each.key, each]));
  writeFileSync(out, read<Line>(out).map(line => { const at = planned.get(line.key), played = kept.get(line.key); return `${JSON.stringify(at && played ? mark(at.q, at.key, at.round, played) : line)}\n`; }).join(""));
}
if (opt.report || opt.rejudge) process.exit(report());
const temp = join(repo, ".tmp"), root = realpathSync(mkdtempSync(join(temp, "te-")));
let close = async (): Promise<void> => {}, closing: Promise<void> | null = null, code = 0;
const finish = () => closing ??= close().catch(e => console.error("닫기:", (e as Error).message)).then(() => { if (!existsSync(join(root, "keep"))) rmSync(root, { recursive: true, force: true }); });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { void finish().finally(() => process.exit(130)); });

if (opt.tone) {
  const { BATCH, rate } = await import("./tone.ts"), rated = new Set(read<ToneLine>(toneOut).map(tone => tone.key)), todo = lines().filter(line => !rated.has(line.key) && line.turns.some(turn => turn.said.length));
  console.log(`말투를 매길 문제 ${todo.length}개`);
  try {
    for (let i = 0; i < todo.length && !closing; i += BATCH) {
      const batch = todo.slice(i, i + BATCH), tones = await rate(batch, opt["judge-model"], root);
      for (const tone of tones) {
        appendFileSync(toneOut, `${JSON.stringify(tone)}\n`);
        if (!hidden && (tone.tone <= 3 || tone.natural <= 3)) { const line = batch.find(each => each.key === tone.key)!; console.log(`말투 ${tone.tone} 자연스러움 ${tone.natural}  ${line.id}: ${tone.why}\n    ${short(line.turns.at(-1)!.said.join(" // "))}`); }
      }
      if (tones.length < batch.length) console.error(`읽지 못한 점수 ${batch.length - tones.length}개. 같은 명령으로 다시 매깁니다`);
    }
  } catch (e) { console.error((e as Error).message); code = 2; }
  await finish();
  process.exit(code || report());
}
if (!opt.yes) { await finish(); stop("실제 AI 의 사용량을 씁니다. 계속하려면 --yes 를 붙이세요."); }

/** 계정의 한도나 로그인 문제. 더 돌려도 되지 않는다. */
const LIMIT = /429|quota|RESOURCE_EXHAUSTED|rate.?limit|usage limit|한도|로그인|login/i;
const done = new Set(lines().map(line => line.key)), todo = plan.filter((each, i) => i % parts === part - 1 && !done.has(each.key));
try {
  if (todo.length) {
    console.log(`돌릴 문제 ${todo.length}개${parts > 1 ? `(${opt.shard} 몫)` : ""}, 이미 돈 것 ${done.size}개`);
    const { real } = await import("./stage.ts"), { play } = await import("./drive.ts"), made = await real(root, cli, { model: opt.model, effort: opt.effort }), { stage } = made;
    close = made.close;
    let failed = 0;
    for (const [i, { q, round, key }] of todo.entries()) {
      if (closing) break;
      try {
        const played = await play(stage, q, `q${i}`), line = mark(q, key, round, played);
        appendFileSync(heardOut, `${JSON.stringify({ key, ...played })}\n`);
        appendFileSync(out, `${JSON.stringify(line)}\n`);
        if (hidden) console.log(`${i + 1}/${todo.length}`); else show(line);
        failed = 0;
      } catch (e) {
        // 뜨지 못했거나 로그인·한도에 걸린 것은 비서의 잘못으로 세지 않고 다음에 다시 돈다.
        const why = [(e as Error).message, ...stage.store.listAllMembers().filter(m => m.kind === "secretary" && m.lastError).map(m => m.lastError!)].join(" · ");
        console.error(`못 돎  ${hidden ? `${i + 1}번째` : q.id}  ${why}`);
        if (LIMIT.test(why) || ++failed >= 3) { console.error("멈춥니다. 같은 명령으로 이어서 돌 수 있습니다."); code = 2; break; }
      }
    }
  }
} catch (e) { console.error((e as Error).message); code = 2; }
await finish();
process.exit(code || report());
