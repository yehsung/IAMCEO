/**
 * 무거운 일 줄의 흉내: 다섯 사람의 일 묶음을 '줄 끔 / 한 줄(0.4.0) / 새 방식'으로 돌려 끝나는 시각을 견준다. 새 방식은 서버가 쓰는 server/lane-rules.ts 를 그대로 부른다.
 *
 *   bun scripts/lane-sim.ts          # 표(묶음마다 200번, 1분쯤)
 *   bun scripts/lane-sim.ts --json   # 숫자만
 *
 * 일의 크기·메모리·겹쳤을 때 느려지는 정도는 정한 값이다(잰 값이 아니다). 그래서 메모리가 넘쳤을 때의 느려짐을 셋(없음·보통·심함)으로 바꿔 가며 모두 본다.
 * 기다리는 동안 팀장이 다른 일을 하는 것은 세지 않는다(새 방식에 불리하게 둔 것이다).
 */
import { laneWidth, planLane, type LaneItem, type LaneKind, type MacLoad } from "../server/lane-rules.ts";

const MIN = 60_000, TICK = 5_000, GB = 1024 ** 3;
interface Step { think: number; kind: LaneKind | "light"; ms: number; cores: number; gb: number; name: string }
interface Lead { project: string; steps: Step[] }
export interface Person { key: string; title: string; cores: number; gb: number; /** macOS·앱·AI 세션이 늘 쓰는 메모리. */ baseGb: number; diskFree?: number; saving?: boolean; make: (rand: () => number) => Lead[] }
export type Mode = "off" | "single" | "new";
export interface Outcome { endMin: number; heavyWaitMin: number; aloneWaitMin: number; aloneRuns: number; spoiled: number; peakLoad: number; extraTurns: number; heavyRuns: number }

function random(seed: number): () => number { let a = seed * 0x9e3779b9 | 0; return () => { a = a + 0x6d2b79f5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const between = (rand: () => number, low: number, high: number) => low + (high - low) * rand();
function lead(rand: () => number, project: string, count: number, think: [number, number], kinds: readonly [weight: number, step: (rand: () => number) => Omit<Step, "think">][]): Lead {
  const total = kinds.reduce((sum, [weight]) => sum + weight, 0);
  return { project, steps: Array.from({ length: count }, () => {
    let pick = rand() * total;
    const [, step] = kinds.find(([weight]) => (pick -= weight) < 0) ?? kinds[0]!;
    return { think: between(rand, ...think) * MIN, ...step(rand) };
  }) };
}
const job = (name: string, kind: Step["kind"], low: number, high: number, cores: number, gb: number) => (rand: () => number): Omit<Step, "think"> => ({ name, kind, ms: between(rand, low, high) * MIN, cores, gb });

export const PEOPLE: readonly Person[] = [
  { key: "a", title: "(가) 8코어·8GB, 프로젝트 하나", cores: 8, gb: 8, baseGb: 4.5, make: rand => [0, 1].map(() => lead(rand, "p1", 14, [3, 12], [[4, job("빌드", "heavy", 2, 5, 6, 1.8)], [3, job("짧은 시험", "mid", 0.3, 1.5, 3, 0.6)], [3, job("그 밖", "light", 0.05, 0.3, 1, 0.1)]])) },
  { key: "b", title: "(나) 10코어·16GB, 웹 일", cores: 10, gb: 16, baseGb: 7, make: rand => [0, 1, 2].map(() => lead(rand, "p1", 40, [1, 5], [[14, job("짧은 시험", "mid", 0.2, 1.5, 3, 0.7)], [5, job("그 밖", "light", 0.05, 0.8, 2, 0.5)], [1, job("앱 빌드", "heavy", 2, 4, 7, 2)]])) },
  { key: "c", title: "(다) 8코어·8GB, 문서·조사", cores: 8, gb: 8, baseGb: 4.5, make: rand => [0, 1].map(() => lead(rand, "p1", 30, [2, 8], [[1, job("그 밖", "light", 0.02, 0.3, 1, 0.1)]])) },
  { key: "d", title: "(라) 10코어·16GB, 앱 개발 둘", cores: 10, gb: 16, baseGb: 7, make: rand => ["p1", "p1", "p2", "p2"].map(project => lead(rand, project, 14, [4, 15], [[8, job("빌드", "heavy", 2, 7, 7, 2.5)], [3, job("앱 시험", "heavy", 5, 12, 6, 3)], [4, job("짧은 시험", "mid", 0.3, 2, 3, 0.7)], [1, job("재기", "alone", 2, 6, 3, 1)]])) },
  { key: "e", title: "(마) 12코어·64GB, 프로젝트 넷", cores: 12, gb: 64, baseGb: 22, make: rand => [...["p1", "p1", "p2", "p2", "p3", "p3", "p4"].map(project => lead(rand, project, 14, [5, 25], [[8, job("빌드", "heavy", 3, 10, 7, 4)], [4, job("전체 시험", "heavy", 12, 30, 5, 5)], [5, job("짧은 시험", "mid", 0.3, 3, 3, 1)], [1, job("재기", "alone", 3, 10, 3, 2)]])),
    { project: "p4", steps: [{ think: 20 * MIN, name: "긴 일", kind: "heavy", ms: 240 * MIN, cores: 4, gb: 5 }] }] },
];
export const STRAINS: readonly { name: string; factor: number }[] = [{ name: "없음", factor: 0 }, { name: "보통", factor: 4 }, { name: "심함", factor: 12 }];

interface Running { step: Step; item: LaneItem; left: number; spoiled: boolean }
/** 한 묶음을 끝까지 돌린다. strain: 메모리가 넘친 비율마다 느려지는 정도. */
export function simulate(person: Person, mode: Mode, seed: number, strain: number, slots: number | null = null): Outcome {
  const leads = person.make(random(seed)).map((one, id) => ({ ...one, id, at: 0, readyAt: one.steps[0]?.think ?? 0, busy: false }));
  const waiting = new Map<string, { step: Step; item: LaneItem; lead: number }>(), running = new Map<string, Running & { lead: number }>(), past = new Map<string, number[]>();
  const out: Outcome = { endMin: 0, heavyWaitMin: 0, aloneWaitMin: 0, aloneRuns: 0, spoiled: 0, peakLoad: 0, extraTurns: 0, heavyRuns: 0 };
  const size = { cores: person.cores, memoryBytes: person.gb * GB };
  let load: MacLoad = { cpuPct: 5, pressure: 1, freeMemory: 1 - person.baseGb / person.gb, freeDisk: person.diskFree ?? 0.3, saving: person.saving ?? false }, lastStartAt: number | null = null, lastAlone: string | null = null, made = 0, now = 0;
  const start = (id: string) => {
    const { step, item, lead } = waiting.get(id)!, waited = now - item.since;
    waiting.delete(id);
    if (step.kind === "alone") { out.aloneRuns++; out.aloneWaitMin += waited / MIN; lastAlone = item.projectId; } else if (step.kind === "heavy") { out.heavyRuns++; out.heavyWaitMin += waited / MIN; }
    if (step.kind !== "light" && step.kind !== "mid") lastStartAt = now;
    running.set(id, { step, item: { ...item, startedAt: now }, left: step.ms, spoiled: false, lead });
  };
  for (; now < 72 * 60 * MIN; now += TICK) {
    for (const one of leads) if (!one.busy && one.at < one.steps.length && now >= one.readyAt) {
      const step = one.steps[one.at]!, id = `j${made++}`, known = past.get(`${one.project} ${step.name}`) ?? [], kind = step.kind === "light" ? "mid" : step.kind;
      // 새 방식의 팀장은 재기와 오래 걸리는 일을 run 에 맡긴다(끝나면 깨우므로 턴이 하나 더 든다).
      const handed = mode === "new" && (kind === "alone" || (kind === "heavy" && step.ms > 10 * MIN));
      if (handed) out.extraTurns++;
      one.busy = true;
      waiting.set(id, { step, lead: one.id, item: { id, kind, projectId: one.project, since: now, startedAt: null, maxMs: kind === "alone" ? 30 * MIN : 40 * MIN, typicalMs: known.length >= 2 ? [...known].sort((a, b) => a - b)[known.length >> 1]! : null, owner: false, shell: !handed } });
    }
    if (waiting.size) {
      if (mode === "off") for (const id of [...waiting.keys()]) start(id);
      else if (mode === "single") {
        for (const [id, { step }] of [...waiting]) if (step.kind !== "heavy") start(id);
        for (const [id, { item }] of [...waiting]) if (now - item.since >= 20 * MIN || ![...running.values()].some(run => run.step.kind === "heavy" && now - run.item.startedAt! < 40 * MIN)) start(id);
      } else {
        // 짧은 시험은 혼자 도는 일이 있을 때만 줄에 선다. 그 밖의 가벼운 일은 서지 않는다.
        const alone = [...waiting.values(), ...running.values()].some(one => one.step.kind === "alone");
        for (const [id, { step }] of [...waiting]) if (step.kind === "light" || (step.kind === "mid" && !alone)) start(id);
        const items = [...[...waiting.values()].map(one => one.item), ...[...running.values()].filter(one => one.step.kind !== "light" && (alone || one.step.kind !== "mid")).map(one => one.item)];
        for (const { id } of planLane({ now, items, size, load, slots, lastStartAt, lastAlone }).start) start(id);
      }
    }
    // 재기를 못 쓰게 만드는 것: 무거운 일이나 짧은 시험이 함께 돈 것.
    const loud = [...running.values()].filter(run => run.step.kind !== "light");
    if (loud.length > 1) for (const run of loud) if (run.step.kind === "alone") run.spoiled = true;
    const wanted = [...running.values()].reduce((sum, run) => sum + run.step.cores, 0) + 0.05 * person.cores, used = person.baseGb + [...running.values()].reduce((sum, run) => sum + run.step.gb, 0);
    const share = Math.min(1, person.cores / wanted), over = Math.max(0, used / person.gb - 1), speed = share / (1 + strain * over);
    out.peakLoad = Math.max(out.peakLoad, wanted);
    load = { ...load, cpuPct: Math.min(100, 100 * wanted / person.cores), freeMemory: Math.max(0, 1 - used / person.gb), pressure: used > person.gb ? 4 : used > person.gb * 0.92 ? 2 : 1 };
    for (const [id, run] of [...running]) {
      run.left -= TICK * speed;
      if (run.left > 0) continue;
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

const SEEDS = 200;
const runs = (person: Person, mode: Mode, strain: number, seeds = SEEDS): Outcome[] => Array.from({ length: seeds }, (_, i) => simulate(person, mode, i + 1, strain));
function mean(all: readonly Outcome[]): Outcome {
  return Object.fromEntries((Object.keys(all[0]!) as (keyof Outcome)[]).map(key => [key, all.reduce((sum, one) => sum + one[key], 0) / all.length])) as unknown as Outcome;
}
export function average(person: Person, mode: Mode, strain: number, seeds = SEEDS): Outcome { return mean(runs(person, mode, strain, seeds)); }
/** late: 새 방식이 '줄 끔'보다 늦게 끝난 분(같은 일 묶음끼리 뺀 값의 평균)과 95% 폭. */
export function compare(people: readonly Person[] = PEOPLE): { person: Person; strain: string; off: Outcome; single: Outcome; new: Outcome; late: { minutes: number; range: number } }[] {
  return people.flatMap(person => STRAINS.map(({ name, factor }) => {
    const off = runs(person, "off", factor), next = runs(person, "new", factor), gaps = next.map((one, i) => one.endMin - off[i]!.endMin), minutes = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    const range = 1.96 * Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - minutes) ** 2, 0) / (gaps.length - 1) / gaps.length);
    return { person, strain: name, off: mean(off), single: average(person, "single", factor), new: mean(next), late: { minutes, range } };
  }));
}
/** 다섯 사람 밖의 확인: 같은 일을 다른 크기의 Mac 에서 하면. 처음 값을 정한 까닭이 일의 양이 아니라 메모리인지 본다. */
const APPS = PEOPLE.find(person => person.key === "d")!;
export const CHECKS: readonly Person[] = [
  { ...APPS, key: "d8", title: "(라)의 일을 8코어·8GB 에서", cores: 8, gb: 8, baseGb: 4.5 },
  { ...APPS, key: "d64", title: "(라)의 일을 12코어·64GB 에서", cores: 12, gb: 64, baseGb: 22 },
];

if (import.meta.main) {
  const rows = [...compare(), ...compare(CHECKS)], n = (value: number, digits = 0) => value.toFixed(digits);
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows.map(({ person, ...rest }) => ({ person: person.key, ...rest })), null, 1));
  else {
    console.log("| 사람 | 메모리 넘칠 때 느려짐 | 끝(분) 끔 / 한 줄 / 새 | 새−끔(분, 95% 폭) | 무거운 일 기다림(분, 건마다) 한 줄 / 새 | 못 쓰는 재기 끔 / 한 줄 / 새 | 최고 부하(코어) 끔 / 새 | 더 든 턴 |\n|---|---|---|---|---|---|---|---|");
    for (const { person, strain, off, single, new: next, late } of rows) {
      const each = (one: Outcome) => n(one.heavyWaitMin / Math.max(1, one.heavyRuns), 1);
      console.log(`| ${person.title} 폭 ${laneWidth({ cores: person.cores, memoryBytes: person.gb * GB })} | ${strain} | ${n(off.endMin)} / ${n(single.endMin)} / ${n(next.endMin)} | ${late.minutes > 0 ? "+" : ""}${n(late.minutes, 1)} ± ${n(late.range, 1)} (${n(100 * late.minutes / off.endMin, 1)}%) | ${each(single)} / ${each(next)} | ${[off, single, next].map(one => n(one.spoiled, 1)).join(" / ")} (${n(off.aloneRuns, 1)}번) | ${n(off.peakLoad)} / ${n(next.peakLoad)} | ${n(next.extraTurns, 1)} |`);
    }
  }
}
