/**
 * 무거운 일 줄의 흉내: 여러 Mac 과 여러 사람의 일을 '줄 끔 / 앞 규칙 / 새 규칙'으로 돌려 견준다. 새 규칙은 서버가 쓰는 server/lane-rules.ts 를 그대로 부른다.
 *
 *   bun scripts/lane-sim.ts                     # 표
 *   bun scripts/lane-sim.ts --what-if           # 가정을 하나씩 바꾸면 12코어·64GB 의 결론이 뒤집히는지
 *   bun scripts/lane-sim.ts --before <파일>     # 앞 규칙(git show <커밋>:server/lane-rules.ts 로 꺼낸 것)도 함께
 *   bun scripts/lane-sim.ts --seeds 100 --json
 *
 * 일의 크기와 겹칠 때 느려지는 정도는 정한 값이다(잰 값이 아니다). 그래서 가정(World)을 바꿔 가며 본다. 일은 단계마다 쓰는 코어가 다르다: 준비(하나쯤) → 컴파일(많이) → 링크(하나쯤).
 * 기다리는 동안 팀장이 다른 일을 하는 것은 세지 않는다(줄에 불리하게 둔 것이다). 진짜 빌드는 돌리지 않는다.
 */
import { LANE, planLane, type LaneItem, type LaneKind, type MacLoad } from "../server/lane-rules.ts";

const MIN = 60_000, TICK = 5_000, GB = 1024 ** 3;
interface Phase { /** 혼자 돌 때 걸리는 시간. */ ms: number; cores: number; gb: number }
interface Step { think: number; kind: LaneKind | "light"; name: string; phases: Phase[] }
interface Lead { project: string; steps: Step[] }
export interface Mac { cores: number; gb: number; /** macOS·앱·AI 세션이 늘 쓰는 메모리. */ baseGb: number; saving?: boolean }
export interface Work { key: string; title: string; mac: Mac; make: (rand: () => number, cores: number) => Lead[]; /** IAMCEO 밖의 프로그램이 쓰는 코어. */ outside?: (minute: number) => number }
/** 사실을 모르는 것들. */
export interface World {
  /** 메모리가 넘친 비율마다 느려지는 정도. */
  strain: number;
  /** 코어보다 많은 일이 겹치면 Mac 전체가 하는 일이 줄어드는 정도: 두 배로 겹치면 1/(1+contention). */
  contention: number;
  /** 줄을 거친 일은 우선순위가 낮아 짧은 일이 먼저 코어를 받는가(실제로 renice 한다). 처음 값은 세지 않는 것이다. */
  nice: boolean;
  /** 느린 코어(전체의 1/3)의 빠르기. 1 이면 모든 코어가 같다. */
  slowCores: number;
  /** 다른 일과 겹친 재기를 한 번 다시 하는가. */
  redo: boolean;
  /** 서버가 CPU 와 메모리를 읽지 못하는가. */
  blind: boolean;
}
export const WORLD: World = { strain: 4, contention: 0.05, nice: false, slowCores: 1, redo: false, blind: false };
export type Mode = "off" | "before" | "new";
export interface Outcome { /** 모두 끝난 때. */ endMin: number; /** 빌드·시험과 재기가 가장 오래 기다린 시간. */ worstWaitMin: number; worstAloneMin: number; heavyWaitMin: number; heavyRuns: number; aloneRuns: number; /** 다른 일과 겹친 재기. */ spoiled: number; /** 한순간 돌려고 한 코어의 최대. */ peakLoad: number; /** 코어의 1.5배 넘게 겹친 시간. */ crowdedMin: number; /** 메모리가 넘친 횟수. */ memoryShort: number; extraTurns: number }

function random(seed: number): () => number { let a = seed * 0x9e3779b9 | 0; return () => { a = a + 0x6d2b79f5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const between = (rand: () => number, low: number, high: number) => low + (high - low) * rand();
type Make = (rand: () => number, cores: number) => Omit<Step, "think">;
const flat = (name: string, kind: Step["kind"], low: number, high: number, cores: number, gb: number): Make => rand => ({ name, kind, phases: [{ ms: between(rand, low, high) * MIN, cores, gb }] });
/** 준비 → 컴파일(코어의 45~95%, wide 로 줄인다) → 링크. 메모리는 컴파일러의 수만큼이고 링크에서 가장 크다. */
function build(name: string, low: number, high: number, gb: number, wide = 1): Make {
  return (rand, cores) => {
    const ms = between(rand, low, high) * MIN, ready = Math.min(ms * 0.3, between(rand, 5_000, 60_000)), link = ms * between(rand, 0.1, 0.35);
    return { name, kind: "heavy", phases: [{ ms: ready, cores: 1.2, gb: gb * 0.3 }, { ms: ms - ready - link, cores: Math.max(2, cores * between(rand, 0.45, 0.95) * wide), gb: gb * 0.8 }, { ms: link, cores: 1.3, gb }] };
  };
}
/** 빌드한 뒤 시험을 돌린다. 시험은 코어를 적게 쓴다. */
function suite(name: string, low: number, high: number, gb: number, testCores: number): Make {
  return (rand, cores) => {
    const ms = between(rand, low, high) * MIN;
    return { name, kind: "heavy", phases: [{ ms: ms * 0.1, cores: 1.2, gb: gb * 0.3 }, { ms: ms * 0.25, cores: Math.max(2, cores * between(rand, 0.45, 0.95)), gb: gb * 0.8 }, { ms: ms * 0.65, cores: testCores * between(rand, 0.6, 1.4), gb }] };
  };
}
function lead(rand: () => number, cores: number, project: string, count: number, think: [number, number], kinds: readonly [weight: number, make: Make][]): Lead {
  const total = kinds.reduce((sum, [weight]) => sum + weight, 0);
  return { project, steps: Array.from({ length: count }, () => {
    let pick = rand() * total;
    const [, make] = kinds.find(([weight]) => (pick -= weight) < 0) ?? kinds[0]!;
    return { think: between(rand, ...think) * MIN, ...make(rand, cores) };
  }) };
}
const SHORT = flat("짧은 시험", "mid", 0.3, 2, 3, 0.7), LIGHT = flat("그 밖", "light", 0.05, 0.3, 1, 0.1), BENCH = flat("재기", "alone", 2, 8, 3, 1);
const apps = (projects: string[], count = 14): Work["make"] => (rand, cores) => projects.map(project => lead(rand, cores, project, count, [4, 15], [[8, build("빌드", 2, 8, 3)], [3, suite("앱 시험", 5, 15, 3, 2.5)], [4, SHORT], [1, BENCH]]));

export const WORKS: readonly Work[] = [
  { key: "a", title: "(가) 앱 하나, 팀장 둘", mac: { cores: 8, gb: 8, baseGb: 4.5 }, make: (rand, cores) => [0, 1].map(() => lead(rand, cores, "p1", 14, [3, 12], [[4, build("빌드", 2, 5, 1.8)], [3, SHORT], [3, LIGHT]])) },
  { key: "b", title: "(나) 웹 일, 팀장 셋", mac: { cores: 10, gb: 16, baseGb: 8 }, make: (rand, cores) => [0, 1, 2].map(() => lead(rand, cores, "p1", 40, [1, 5], [[14, SHORT], [5, flat("그 밖", "light", 0.05, 0.8, 2, 0.5)], [1, build("앱 빌드", 2, 4, 2)]])) },
  { key: "c", title: "(다) 문서·조사", mac: { cores: 8, gb: 8, baseGb: 4.5 }, make: (rand, cores) => [0, 1].map(() => lead(rand, cores, "p1", 30, [2, 8], [[1, LIGHT]])) },
  { key: "d", title: "(라) 앱 둘, 팀장 넷", mac: { cores: 10, gb: 16, baseGb: 8 }, make: apps(["p1", "p1", "p2", "p2"]) },
  { key: "e", title: "(마) 프로젝트 넷, 팀장 일곱", mac: { cores: 12, gb: 64, baseGb: 30 }, make: (rand, cores) => [...["p1", "p1", "p2", "p2", "p3", "p3", "p4"].map(project => lead(rand, cores, project, 14, [5, 25], [[8, build("빌드", 3, 10, 4)], [4, suite("전체 시험", 12, 30, 5, 3)], [5, SHORT], [1, BENCH]])),
    { project: "p4", steps: [{ think: 20 * MIN, name: "긴 일", kind: "heavy", phases: [{ ms: 240 * MIN, cores: 2, gb: 5 }] }] }] },
  // 이 Mac 에서 실제로 막혔던 모양: 큰 일 여섯이 한꺼번에 오고, 저마다 코어를 셋쯤만 쓴다.
  { key: "f", title: "(바) 큰 일 여섯이 한꺼번에", mac: { cores: 12, gb: 64, baseGb: 40 }, make: (rand, cores) => ["p1", "p1", "p2", "p2", "p3", "p3"].map(project => lead(rand, cores, project, 4, [0, 2], [[1, suite("앱 시험", 15, 50, 5, 2)], [1, build("앱 빌드", 8, 25, 4, 0.5)]])) },
  { key: "g", title: "(사) 앱 둘, 밖의 프로그램이 코어 8개를 두 시간", mac: { cores: 12, gb: 64, baseGb: 40 }, make: apps(["p1", "p1", "p2", "p2"]), outside: minute => minute >= 20 && minute < 140 ? 8 : 0.5 },
  { key: "h", title: "(아) 온종일 빌드만, 팀장 여섯", mac: { cores: 12, gb: 64, baseGb: 40 }, make: (rand, cores) => ["p1", "p1", "p2", "p2", "p3", "p3"].map(project => lead(rand, cores, project, 14, [1, 4], [[1, build("빌드", 3, 12, 4)]])) },
  { key: "i", title: "(자) 셸의 빌드 스무 개가 한꺼번에", mac: { cores: 12, gb: 64, baseGb: 40 }, make: (rand, cores) => Array.from({ length: 20 }, (_, i) => lead(rand, cores, `p${i % 4 + 1}`, 1, [0, 0.2], [[1, build("빌드", 4, 9, 4)]])) },
];
export const MACS: readonly (Mac & { title: string })[] = [
  { title: "8코어·8GB", cores: 8, gb: 8, baseGb: 4.5 }, { title: "8코어·16GB", cores: 8, gb: 16, baseGb: 8 }, { title: "10코어·16GB", cores: 10, gb: 16, baseGb: 8 }, { title: "10코어·24GB", cores: 10, gb: 24, baseGb: 12 },
  { title: "12코어·64GB", cores: 12, gb: 64, baseGb: 40 }, { title: "16코어·48GB", cores: 16, gb: 48, baseGb: 26 }, { title: "24코어·128GB", cores: 24, gb: 128, baseGb: 50 },
];
export type Planner = (input: never) => { start: { id: string }[] };

interface Running { step: Step; item: LaneItem; lead: number; phase: number; left: number; spoiled: boolean; again: boolean }
/** 한 묶음을 끝까지 돌린다. plan 은 차례를 정하는 규칙(before 면 앞 규칙). */
export function simulate(work: Work, mode: Mode, seed: number, world: World = WORLD, mac: Mac = work.mac, plan: Planner = planLane as Planner): Outcome {
  const leads = work.make(random(seed), mac.cores).map((one, id) => ({ ...one, id, at: 0, readyAt: one.steps[0]?.think ?? 0, busy: false }));
  const waiting = new Map<string, { step: Step; item: LaneItem; lead: number }>(), running = new Map<string, Running>(), past = new Map<string, number[]>();
  const out: Outcome = { endMin: 0, worstWaitMin: 0, worstAloneMin: 0, heavyWaitMin: 0, heavyRuns: 0, aloneRuns: 0, spoiled: 0, peakLoad: 0, crowdedMin: 0, memoryShort: 0, extraTurns: 0 };
  const size = { cores: mac.cores, memoryBytes: mac.gb * GB }, median = (list: number[]) => list.length >= 2 ? [...list].sort((a, b) => a - b)[list.length >> 1]! : null;
  let load: MacLoad = { cpuPct: 5, pressure: 1, freeMemory: 1 - mac.baseGb / mac.gb, freeDisk: 0.3, saving: mac.saving ?? false }, lastStartAt: number | null = null, lastAlone: string | null = null, made = 0, now = 0, over = false;
  const start = (id: string) => {
    const { step, item, lead } = waiting.get(id)!, waited = (now - item.since) / MIN;
    waiting.delete(id);
    if (step.kind === "alone") out.worstAloneMin = Math.max(out.worstAloneMin, waited); else out.worstWaitMin = Math.max(out.worstWaitMin, waited);
    if (step.kind === "alone") { out.aloneRuns++; lastAlone = item.projectId; } else if (step.kind === "heavy") { out.heavyRuns++; out.heavyWaitMin += waited; }
    if (step.kind !== "light" && step.kind !== "mid") lastStartAt = now;
    running.set(id, { step, item: { ...item, startedAt: now }, lead, phase: 0, left: step.phases[0]!.ms, spoiled: false, again: false });
  };
  for (; now < 96 * 60 * MIN; now += TICK) {
    for (const one of leads) if (!one.busy && one.at < one.steps.length && now >= one.readyAt) {
      const step = one.steps[one.at]!, id = `j${made++}`, known = past.get(`${one.project} ${step.name}`) ?? [], kind = step.kind === "light" ? "mid" : step.kind;
      // 줄이 있는 팀장은 재기와 오래 걸리는 일을 run 에 맡긴다(끝나면 깨우므로 턴이 하나 더 든다).
      const handed = mode !== "off" && (kind === "alone" || (kind === "heavy" && step.phases.reduce((sum, phase) => sum + phase.ms, 0) > 10 * MIN));
      if (handed) out.extraTurns++;
      one.busy = true;
      waiting.set(id, { step, lead: one.id, item: { id, kind, projectId: one.project, since: now, startedAt: null, maxMs: kind === "alone" ? 30 * MIN : 40 * MIN, typicalMs: median(known), owner: false, shell: !handed } });
    }
    // 기록이 없어 셸에서 기다리던 것도 상한이 다 되면 run 에 맡긴다(build-lane.ts handOff). 상한에서 한꺼번에 시작하지 않는다.
    for (const one of waiting.values()) if (mode === "new" && one.step.kind === "heavy" && one.item.shell && now - one.item.since >= LANE.waitMs - 30_000) { one.item.shell = false; out.extraTurns++; }
    if (waiting.size) {
      if (mode === "off") for (const id of [...waiting.keys()]) start(id);
      else {
        // 짧은 시험은 혼자 도는 일이 있을 때만 줄에 선다. 그 밖의 가벼운 일은 서지 않는다.
        const alone = [...waiting.values(), ...running.values()].some(one => one.step.kind === "alone");
        for (const [id, { step }] of [...waiting]) if (step.kind === "light" || (step.kind === "mid" && !alone)) start(id);
        const items = [...[...waiting.values()].map(one => one.item), ...[...running.values()].filter(one => one.step.kind !== "light" && (alone || one.step.kind !== "mid")).map(one => one.item)];
        for (const { id } of plan({ now, items, size, load: world.blind ? { ...load, cpuPct: null, freeMemory: null, pressure: null } : load, slots: null, lastStartAt, lastAlone } as never).start) start(id);
      }
    }
    const loud = [...running.values()].filter(run => run.step.kind !== "light");
    // 재기를 못 쓰게 만드는 것: 무거운 일이나 짧은 시험이 함께 돈 것.
    if (loud.length > 1) for (const run of loud) if (run.step.kind === "alone") run.spoiled = true;
    const phaseOf = (run: Running) => run.step.phases[run.phase]!, sum = (list: Running[], of: (phase: Phase) => number) => list.reduce((total, run) => total + of(phaseOf(run)), 0), all = [...running.values()];
    const other = (work.outside?.(now / MIN) ?? 0) + 0.05 * mac.cores, wanted = sum(all, phase => phase.cores) + other, used = mac.baseGb + sum(all, phase => phase.gb);
    // 이 Mac 이 지금 할 수 있는 일의 양.
    const fast = mac.cores * 2 / 3, power = (Math.min(wanted, fast) + Math.min(Math.max(0, wanted - fast), mac.cores - fast) * world.slowCores) / (1 + world.contention * Math.max(0, wanted / mac.cores - 1)) / (1 + world.strain * Math.max(0, used / mac.gb - 1));
    const low = (run: Running) => world.nice && mode !== "off" && run.step.kind === "heavy", first = other + sum(all.filter(run => !low(run)), phase => phase.cores), speedFirst = first ? Math.min(1, power / first) : 1, speedLow = Math.max(0.05, Math.min(1, (power - first * speedFirst) / Math.max(0.01, wanted - first)));
    const even = Math.min(1, power / wanted);
    out.peakLoad = Math.max(out.peakLoad, wanted);
    if (wanted > mac.cores * 1.5) out.crowdedMin += TICK / MIN;
    if (used > mac.gb && !over) out.memoryShort++;
    over = used > mac.gb;
    const busy = Math.min(100, 100 * wanted / mac.cores);
    load = { ...load, cpuPct: busy, freeMemory: Math.max(0, 1 - used / mac.gb), pressure: used > mac.gb ? 4 : used > mac.gb * 0.92 ? 2 : 1 };
    for (const [id, run] of [...running]) {
      const speed = world.nice && mode !== "off" ? low(run) ? speedLow : speedFirst : even;
      run.left -= TICK * speed;
      if (run.left > 0) continue;
      if (++run.phase < run.step.phases.length) { run.left += phaseOf(run).ms; continue; }
      if (run.spoiled && world.redo && !run.again && run.step.kind === "alone") { run.phase = 0; run.left = run.step.phases[0]!.ms; run.spoiled = false; run.again = true; continue; }
      running.delete(id);
      if (run.spoiled) out.spoiled++;
      const one = leads[run.lead]!, name = `${one.project} ${run.step.name}`;
      past.set(name, [...(past.get(name) ?? []), now + TICK - run.item.startedAt!].slice(-5));
      one.busy = false; one.at++;
      one.readyAt = now + TICK + (one.steps[one.at]?.think ?? 0);
      out.endMin = (now + TICK) / MIN;
    }
    if (!running.size && !waiting.size && leads.every(one => one.at >= one.steps.length)) break;
  }
  return out;
}

export interface Row { title: string; mac: Mac; off: Outcome; before?: Outcome; new: Outcome; /** 새 규칙이 줄 끔보다 늦게 끝난 분(같은 일 묶음끼리 뺀 값의 평균)과 95% 폭. */ late: { minutes: number; range: number } }
/** 묶음마다의 평균. 가장 오래 기다린 시간만은 모든 묶음의 최대다. */
export function compare(work: Work, world: World = WORLD, mac: Mac = work.mac, seeds = 100, before?: Planner, first = 1): Row {
  const run = (mode: Mode, plan?: Planner) => Array.from({ length: seeds }, (_, i) => simulate(work, mode, first + i, world, mac, plan));
  const mean = (all: Outcome[]) => ({ ...Object.fromEntries((Object.keys(all[0]!) as (keyof Outcome)[]).map(key => [key, all.reduce((sum, one) => sum + one[key], 0) / all.length])), worstWaitMin: Math.max(...all.map(one => one.worstWaitMin)), worstAloneMin: Math.max(...all.map(one => one.worstAloneMin)) }) as unknown as Outcome;
  const off = run("off"), next = run("new"), gaps = next.map((one, i) => one.endMin - off[i]!.endMin), minutes = gaps.reduce((sum, gap) => sum + gap, 0) / seeds;
  return { title: work.title, mac, off: mean(off), ...(before ? { before: mean(run("before", before)) } : {}), new: mean(next), late: { minutes, range: 1.96 * Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - minutes) ** 2, 0) / Math.max(1, seeds - 1) / seeds) } };
}

if (import.meta.main) {
  const args = process.argv, value = (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const seeds = Number(value("--seeds") ?? 100), path = value("--before"), before = path ? (await import(path) as { planLane: Planner }).planLane : undefined;
  const n = (number: number, digits = 0) => number.toFixed(digits), macName = (mac: Mac) => `${mac.cores}코어·${mac.gb}GB`;
  const print = (rows: Row[]) => {
    if (args.includes("--json")) return console.log(JSON.stringify(rows, null, 1));
    const three = (row: Row, of: (one: Outcome) => string) => [row.off, ...(row.before ? [row.before] : []), row.new].map(of).join(" / "), modes = before ? "끔 / 앞 / 새" : "끔 / 새";
    console.log(`| 일 | Mac | 모두 끝(분) ${modes} | 새−끔(분, 95% 폭) | 가장 오래 기다린 빌드·시험(분) ${modes} | 가장 오래 기다린 재기(분) ${modes} | 최고 부하(코어) ${modes} | 1.5배 넘게 겹침(분) ${modes} | 메모리 넘침(번) ${modes} | 겹친 재기 ${modes} |\n|---|---|---|---|---|---|---|---|---|---|`);
    for (const row of rows) console.log(`| ${row.title} | ${macName(row.mac)} | ${three(row, one => n(one.endMin))} | ${row.late.minutes > 0 ? "+" : ""}${n(row.late.minutes, 1)} ± ${n(row.late.range, 1)} (${n(100 * row.late.minutes / row.off.endMin, 1)}%) | ${three(row, one => n(one.worstWaitMin))} | ${three(row, one => n(one.worstAloneMin))} | ${three(row, one => n(one.peakLoad))} | ${three(row, one => n(one.crowdedMin))} | ${three(row, one => n(one.memoryShort, 1))} | ${three(row, one => n(one.spoiled, 1))} (${n(row.off.aloneRuns, 1)}) |`);
  };
  if (args.includes("--what-if")) {
    const big = WORKS.filter(work => ["d", "e", "f", "g", "h"].includes(work.key)), mac = MACS.find(one => one.gb === 64)!;
    for (const [name, change] of [["처음 가정", {}], ["겹쳐도 손해가 없음", { contention: 0 }], ["겹치면 많이 느려짐", { contention: 0.2 }], ["느린 코어는 절반 빠르기", { slowCores: 0.5 }], ["낮은 우선순위를 셈", { nice: true }], ["겹친 재기는 다시 함", { redo: true }], ["여유를 읽지 못함", { blind: true }], ["메모리를 이미 52GB 씀", {}]] as [string, Partial<World>][]) {
      console.log(`\n### ${name}\n`);
      print(big.map(work => compare(work, { ...WORLD, ...change }, name.startsWith("메모리를") ? { ...mac, baseGb: 52 } : mac, seeds, before)));
    }
  } else {
    print(WORKS.map(work => compare(work, WORLD, work.mac, seeds, before)));
    console.log("\n같은 일을 다른 크기의 Mac 에서\n");
    print(MACS.flatMap(mac => WORKS.filter(work => ["d", "h"].includes(work.key)).map(work => compare(work, WORLD, mac, seeds, before))));
  }
}
