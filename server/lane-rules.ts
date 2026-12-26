// 0.5.0: 이 Mac 의 무거운 일을 어떤 차례로 시작할지 정하는 규칙. 순수 함수만 둔다: 서버(build-lane.ts)와 흉내(scripts/lane-sim.ts)가 같은 것을 부른다.
//
// 지키는 것
// - 도는 무거운 일이 없으면 여유를 보지 않고 바로 시작한다. 한가한 Mac 에서 줄 때문에 늦어지지 않는다.
// - 둘째부터는 정해 둔 개수가 아니라 지금 남은 코어와 메모리로 정한다. 끝(코어 수의 2/3)은 재는 값에 속았을 때를 위한 것이다. 재는 값은 이 Mac 전체의 것이라 IAMCEO 밖의 일도 들어 있다.
// - 막 시작한 일은 아직 코어를 쓰지 않는다. 그 일이 쓸 몫을 잡아 두고, 재는 값에 드러나는 만큼 풀어 간다. 한순간 비어 보여 한꺼번에 시작하지 않는다.
// - 도는 일을 멈추지 않는다. 오래 도는 일은 판정에서 빼서(maxMs) 다른 일을 영영 막지 못하게 한다.
// - 맨 앞의 무거운 일이 시작하지 못하면 뒤의 무거운 일도 기다린다. 먼저 가는 것은 짧은 시험(mid)뿐이라 큰 일이 끝없이 밀리지 않는다.
//   같은 이름이 전에 쓴 코어를 적어 두고 작은 일을 먼저 보내는 것은 넣지 않았다. 흉내에서 끝나는 때가 달라지지 않았다.

/** heavy: 무거운 빌드·맡긴 일. mid: 짧은 시험·형 검사(혼자 도는 일이 있을 때만 선다). alone: 도는 동안 다른 무거운 일이 없어야 하는 일. */
export type LaneKind = "heavy" | "mid" | "alone";
export interface MacSize { cores: number; memoryBytes: number }
/** 지금 여유. 재지 못한 것은 null. */
export interface MacLoad {
  /** 최근 몇 초의 CPU 사용률(0~100). */
  cpuPct: number | null;
  /** macOS 의 메모리 압박: 1 보통, 2 주의, 4 위험. */
  pressure: number | null;
  /** 남은 메모리·저장 공간의 비율(0~1). */
  freeMemory: number | null; freeDisk: number | null;
  /** 남은 저장 공간의 크기. 없으면 비율만 본다. */
  freeDiskBytes?: number | null;
  /** 배터리로 쓰거나 저전력 모드다. 모르면 false. */
  saving: boolean;
}
export interface LaneItem {
  id: string; kind: LaneKind; projectId: string | null;
  since: number; startedAt: number | null;
  /** 시작한 뒤 이만큼 지나면 판정에서 뺀다. */
  maxMs: number;
  /** 같은 이름이 보통 걸린 시간. 기록이 없으면 null. */
  typicalMs: number | null;
  /** 대표가 직접 쓴 글이나 급한 지시의 일. */
  owner: boolean;
  /** 셸이 기다리는 일이라 상한이 차면 그냥 시작한다. 맡긴 일(run job)은 아니다. */
  shell: boolean;
}
/** 시작하지 못한 까닭. ahead: 앞의 일, alone: 혼자 도는 일, memory·disk·busy: 여유가 없음. */
export type LaneReason = "ahead" | "alone" | "memory" | "disk" | "busy";
/** 까닭을 AI 에게 보이는 말. */
export const LANE_WHY: Record<LaneReason, string> = { ahead: "앞의 일을 기다림", alone: "혼자 도는 일을 기다림", memory: "메모리 모자람", disk: "저장 공간 모자람", busy: "CPU 가 참" };
export interface LaneInput {
  now: number; items: readonly LaneItem[];
  size: MacSize | null; load: MacLoad | null;
  /** 정한 수. null 이면 지금 남은 코어와 메모리로 정한다. */
  slots: number | null;
  /** 마지막으로 혼자 돈 일의 프로젝트. */
  lastAlone: string | null;
}
export interface LaneStart { id: string; /** 기다림의 상한이 찼다. */ late: boolean; /** alone 을 시작할 때 앱 밖의 프로그램이 쓰던 CPU. */ crowdedPct?: number }
export interface LanePlan { line: string[]; start: LaneStart[]; why: Map<string, LaneReason> }

export const LANE = {
  /** 셸이 기다리는 최대 시간. 절반이 지나면 맨 앞으로 온다. */
  waitMs: 20 * 60_000,
  /** 이만큼 기다렸으면 오래 기다린 것으로 보고 까닭을 알린다. */
  longMs: 10 * 60_000,
  /** 무거운 일 하나가 쓸 것으로 보는 코어의 몫. 시작한 뒤 rampMs 동안 고르게 줄이며 잡아 둔다: 그만큼 재는 값에 드러난다. */
  coreShare: 1 / 2, rampMs: 60_000,
  /** 남은 코어가 전체의 이만큼이면 하나 더 시작한다. 한 몫이 다 비기를 기다리면 남은 코어가 논다. */
  spare: 1 / 16,
  /** 컴파일러 하나(코어 하나)가 쓰는 메모리. 코어보다 천천히 드러나고, 다 드러난 뒤에도 keepMemory 만큼은 남겨 둔다: 링크에서 다시 늘어난다. */
  memoryPerCore: 0.7 * 1024 ** 3, memoryRampMs: 5 * 60_000, keepMemory: 1 / 3,
  /** 여유를 읽지 못했을 때: 이만큼은 다시 재기를 기다리고, 그 뒤에는 Mac 의 크기로 정한 수(laneWidth)만큼만, 이 사이를 두고 시작한다. */
  readMs: 10_000, settleMs: 15_000,
  /**
   * 이만큼 기다렸고 macOS 가 메모리 압박이 없다고 하면, 재는 값이 모자라도 크기로 정한 수(laneWidth)까지는 하나씩 더 시작한다.
   * 메모리를 늘 많이 쓰거나 밖의 프로그램이 늘 바쁜 Mac 에서는 여유가 끝내 나지 않아 종일 한 줄로 선다.
   */
  relaxMs: 10 * 60_000,
  /** alone 을 위해 새 일을 막는 최대 시간. 도는 일의 남은 시간이 이보다 길면 막지 않는다. */
  clearMs: 10 * 60_000,
  /** alone 이 이만큼 기다렸으면 남은 시간을 따지지 않고 비운다. 긴 빌드가 엇갈려 이어지면 '곧 끝나는' 때가 영영 오지 않는다. */
  patienceMs: 30 * 60_000,
  /** alone 이 돈 것으로 보는 최대 시간. 전에 이보다 오래 걸렸으면 비우지 않는다. */
  aloneMs: 30 * 60_000,
  /** 줄에 일이 없는데 앱 밖의 프로그램이 바쁘면 이만큼까지 기다린다. */
  calmMs: 5 * 60_000, calmPct: 25,
  /** PM 에게 보이는 수의 끝. */
  most: 8,
  /** 코어가 남아 보여도 코어 수의 이만큼까지만 함께 돌린다. 내려받기나 준비로 한동안 쉬던 일들이 나중에 함께 컴파일하거나, 재는 값이 늘 비었다고 나와도 끝없이 늘지 않는다. */
  crowd: 2 / 3,
  coresPerJob: 4, memoryPerJob: 8 * 1024 ** 3, widest: 3,
  /** 저장 공간이 이 비율보다 적으면 모자란 것으로 본다. 다만 diskEnough 가 남았으면 아니다: 2TB 의 5% 는 100GB 라 빌드 둘에 넉넉하다. 512GB 까지는 5% 가 더 작아 비율만 본 것과 같다. */
  diskLeft: 0.05, diskEnough: 25 * 1024 ** 3,
} as const;

/** 크기만 보고 정한 수. 여유를 읽지 못했을 때와, 1~3 만 읽는 옛 앱에 보일 때 쓴다. 크기를 모르거나 전기를 아낄 때는 하나. */
export function laneWidth(size: MacSize | null, saving = false): 1 | 2 | 3 {
  if (!size || saving) return 1;
  // 8GB 라고 적힌 Mac 도 조금 모자라게 읽힐 수 있어 반올림한다.
  const fit = Math.floor(Math.min(size.cores / LANE.coresPerJob, Math.round(size.memoryBytes / LANE.memoryPerJob * 10) / 10));
  return Math.min(LANE.widest, Math.max(1, fit)) as 1 | 2 | 3;
}

/**
 * 고르지 않은 서버에서 줄을 켤 크기인가. 흉내(scripts/lane-sim.ts)에서 '줄 끔'보다 늦게 끝나지 않은 크기만이다: 두 일이 함께 들어가지 않는 메모리(8GB 급).
 * 그보다 크면 재기를 혼자 돌리느라, 또는 밖의 프로그램에 코어를 내주느라 몇 % 늦을 수 있다. 그 크기에서는 사람이 켠다.
 */
export function laneDefaultOn(size: MacSize): boolean { return size.memoryBytes < 1.5 * LANE.memoryPerJob; }

export function diskShort(load: MacLoad): boolean { return load.freeDisk !== null && load.freeDisk < LANE.diskLeft && (load.freeDiskBytes ?? 0) < LANE.diskEnough; }

const readable = (load: MacLoad): boolean => load.cpuPct !== null && load.freeMemory !== null;
/** 도는 무거운 일 옆에 하나 더 시작하지 못하는 까닭. 시작해도 되면 null. started 는 도는 일마다 시작한 때, waited 는 기다린 시간이다. */
function shortOf(started: readonly number[], size: MacSize | null, load: MacLoad | null, now: number, waited: number): LaneReason | null {
  if (load?.saving) return "ahead";
  const scarce = scarceOf(load);
  if (scarce) return scarce;
  if (!size || !load || !readable(load)) {
    if (waited < LANE.readMs || started.some(at => now - at < LANE.settleMs)) return "busy";
    return started.length < laneWidth(size) ? null : "ahead";
  }
  if (started.length >= Math.max(laneWidth(size), Math.floor(size.cores * LANE.crowd))) return "ahead";
  const need = size.cores * LANE.coreShare, needBytes = need * LANE.memoryPerCore;
  let cores = size.cores * (1 - load.cpuPct! / 100), bytes = size.memoryBytes * load.freeMemory!;
  for (const at of started) { cores -= need * Math.max(0, 1 - (now - at) / LANE.rampMs); bytes -= needBytes * Math.max(LANE.keepMemory, 1 - (now - at) / LANE.memoryRampMs); }
  const short = bytes < needBytes ? "memory" : cores < size.cores * LANE.spare ? "busy" : null;
  return short && waited >= LANE.relaxMs && load.pressure === 1 && started.length < laneWidth(size) && started.every(at => now - at >= (short === "memory" ? LANE.memoryRampMs : LANE.rampMs)) ? null : short;
}

/**
 * 지금 이 Mac 에서 함께 돌 수 있는 무거운 일의 수(도는 것까지)와, 모자라서 하나뿐이면 그 까닭. PM 에게 보인다(mac-facts.ts). started 는 도는 일마다 시작한 때.
 * 나눌 때 쓰는 수라 코어가 잠깐 찬 것은 크기로 정한 수까지는 세지 않는다. 실제로 시작하는 때는 planLane 이 정한다.
 */
export function laneRoom(input: Pick<LaneInput, "now" | "size" | "load" | "slots"> & { started: readonly number[] }): { count: number; short: "memory" | "disk" | null } {
  const { now, size, load, slots } = input, scarce = scarceOf(load), width = laneWidth(size, load?.saving);
  if (scarce) return { count: 1, short: scarce };
  if (slots !== null) return { count: slots, short: null };
  if (!load || !readable(load)) return { count: width, short: null };
  const all = input.started.length ? [...input.started] : [now];
  let short: LaneReason | null = null;
  while (all.length < LANE.most && (!(short = shortOf(all, size, load, now, 0)) || (short === "busy" && all.length < width))) all.push(now);
  // 하나씩만 도는 크기의 Mac 에서는 남은 메모리가 적은 것이 보통이다. 알리지 않는다.
  return { count: all.length, short: all.length === 1 && width > 1 && short === "memory" ? short : null };
}
/** 둘째를 시작하지 않을 만큼 메모리나 저장 공간이 모자란가. */
export function scarceOf(load: MacLoad | null): "memory" | "disk" | null { return !load ? null : (load.pressure ?? 1) > 1 ? "memory" : diskShort(load) ? "disk" : null; }

const counted = (item: LaneItem, now: number): boolean => item.startedAt !== null && now - item.startedAt < item.maxMs;
/** 전에 너무 오래 걸린 재기는 비워 주지 않는다. */
const clears = (item: LaneItem): boolean => item.kind === "alone" && (item.typicalMs ?? 0) <= LANE.aloneMs;

/** 기다리는 것을 차례대로: 상한의 절반을 넘게 기다린 것, 대표가 직접 쓴 글의 일, 온 차례. 한 프로젝트가 alone 을 이어서 하면 처음 그만큼은 다른 프로젝트가 먼저다. */
export function laneOrder(input: Pick<LaneInput, "now" | "items" | "lastAlone">, waitMs: number = LANE.waitMs): LaneItem[] {
  const waiting = input.items.filter(item => item.startedAt === null);
  const rank = new Map(waiting.map(item => {
    const again = item.kind === "alone" && input.lastAlone !== null && item.projectId === input.lastAlone && waiting.some(other => other.projectId !== item.projectId);
    // 오래 기다린 것이 먼저다. 다른 프로젝트의 일이 끊이지 않으면 이어서 온 재기가 영영 맨 뒤에 남는다.
    return [item.id, input.now - item.since >= waitMs / 2 ? 0 : again ? 3 : item.owner ? 1 : 2] as const;
  }));
  return waiting.sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || a.since - b.since);
}

export function planLane(input: LaneInput, waitMs: number = LANE.waitMs): LanePlan {
  const { now, load, size } = input, order = laneOrder(input, waitMs), start: LaneStart[] = [], why = new Map<string, LaneReason>();
  const active = input.items.filter(item => counted(item, now));
  // 최대 시간이 지나도록 도는 일이 있으면 어차피 혼자 돌 수 없다. 비우지 않고 보통의 차례로 돌린 뒤 겹쳤다고 적는다.
  const crowd = input.items.some(item => item.kind !== "mid" && item.startedAt !== null && !counted(item, now));
  let clearing = false, held: LaneReason | null = null;
  const go = (item: LaneItem, extra: Partial<LaneStart> = {}) => { start.push({ id: item.id, late: false, ...extra }); active.push({ ...item, startedAt: now }); };
  for (const item of order) {
    // 셸은 끝없이 붙잡지 않는다. 혼자 도는 일이 있어도 시작하고, 그 일의 결과에 겹쳤다고 적는다.
    if (item.shell && now - item.since >= waitMs) { go(item, { late: true }); continue; }
    // 비우는 동안에도 앞의 무거운 일이 아직 돌면 짧은 시험은 보낸다: 막아도 혼자 돌 때가 빨라지지 않는다.
    if (clearing && item.kind === "mid" && active.some(one => one.kind !== "mid")) { go(item); continue; }
    if (clearing || (!crowd && active.some(clears))) { why.set(item.id, "alone"); continue; }
    if (item.kind === "mid") { go(item); continue; }
    if (item.kind === "alone" && !crowd) {
      if (active.length) {
        why.set(item.id, "ahead");
        // 도는 일이 곧 끝날 때만 새 일을 막고 비운다. 남은 시간을 모르면 정해 둔 만큼만 막는다.
        clearing = clears(item) && (now - item.since >= LANE.patienceMs || active.every(one => one.typicalMs !== null && now - one.startedAt! < one.typicalMs
          ? one.typicalMs - (now - one.startedAt!) <= LANE.clearMs
          : now - Math.max(one.startedAt!, item.since) < LANE.clearMs));
        continue;
      }
      const cpu = load?.cpuPct ?? null;
      if (load && now - item.since < LANE.calmMs && (cpu === null || cpu > LANE.calmPct)) { why.set(item.id, "busy"); continue; }
      go(item, cpu !== null && cpu > LANE.calmPct ? { crowdedPct: Math.round(cpu) } : {});
      continue;
    }
    const heavy = active.filter(one => one.kind !== "mid");
    // 앞의 무거운 일이 여유가 없어 기다리면 뒤의 것도 기다린다.
    if (heavy.length) held ??= input.slots === null ? shortOf(heavy.map(one => one.startedAt!), size, load, now, now - item.since) : heavy.length < input.slots ? null : "ahead";
    if (heavy.length && held) { why.set(item.id, held); continue; }
    go(item);
  }
  return { line: order.map(item => item.id), start, why };
}

/** <run>/build 안의 표시 파일: 혼자 돌아야 하는 일이 기다리거나 돌고 있다. 줄이 만들고 훅(runner/build-hook.ts)이 본다. */
export const ALONE_FLAG = "alone";
