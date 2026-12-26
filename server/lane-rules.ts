// 0.5.0: 이 Mac 의 무거운 일을 어떤 차례로 시작할지 정하는 규칙. 순수 함수만 둔다: 서버(build-lane.ts)와 흉내(scripts/lane-sim.ts)가 같은 것을 부른다.
//
// 지키는 것
// - 도는 무거운 일이 없으면 여유를 보지 않고 바로 시작한다. 한가한 Mac 에서 줄 때문에 늦어지지 않는다.
// - 도는 일을 멈추지 않는다. 오래 도는 일은 판정에서 빼서(maxMs) 다른 일을 영영 막지 못하게 한다.
// - Mac 의 크기에 대한 비율과 압박 단계로 정한다. 고정된 GB 값은 큰 디스크에서 비율이 너무 커지는 것을 막는 데만 쓴다(diskEnough).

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
export interface LaneInput {
  now: number; items: readonly LaneItem[];
  size: MacSize | null; load: MacLoad | null;
  /** 정한 수. null 이면 Mac 의 크기와 여유로 정한다. */
  slots: number | null;
  /** 마지막으로 무거운 일을 시작한 때, 마지막으로 혼자 돈 일의 프로젝트. */
  lastStartAt: number | null; lastAlone: string | null;
}
export interface LaneStart { id: string; /** 기다림의 상한이 찼다. */ late: boolean; /** alone 을 시작할 때 앱 밖의 프로그램이 쓰던 CPU. */ crowdedPct?: number }
export interface LanePlan { line: string[]; start: LaneStart[]; why: Map<string, LaneReason> }

export const LANE = {
  /** 셸이 기다리는 최대 시간. 절반이 지나면 맨 앞으로 온다. */
  waitMs: 20 * 60_000,
  /** 하나를 시작한 뒤 그 일이 쓰는 만큼이 드러날 때까지. */
  settleMs: 15_000,
  /** alone 을 위해 새 일을 막는 최대 시간. 도는 일의 남은 시간이 이보다 길면 막지 않는다. */
  clearMs: 10 * 60_000,
  /** alone 이 이만큼 기다렸으면 남은 시간을 따지지 않고 비운다. 긴 빌드가 엇갈려 이어지면 '곧 끝나는' 때가 영영 오지 않는다. */
  patienceMs: 30 * 60_000,
  /** alone 이 돈 것으로 보는 최대 시간. 전에 이보다 오래 걸렸으면 비우지 않는다. */
  aloneMs: 30 * 60_000,
  /** 줄에 일이 없는데 앱 밖의 프로그램이 바쁘면 이만큼까지 기다린다. */
  calmMs: 5 * 60_000, calmPct: 25,
  coresPerJob: 4, memoryPerJob: 8 * 1024 ** 3, widest: 3,
  /** 저장 공간이 이 비율보다 적으면 모자란 것으로 본다. 다만 diskEnough 가 남았으면 아니다: 2TB 의 5% 는 100GB 라 빌드 둘에 넉넉하다. 512GB 까지는 5% 가 더 작아 비율만 본 것과 같다. */
  diskLeft: 0.05, diskEnough: 25 * 1024 ** 3,
} as const;

/** 한 번에 돌릴 무거운 일의 최대 수. 크기를 모르거나 전기를 아낄 때는 하나. 옛 앱이 1~3 만 읽어 3을 넘기지 않는다. */
export function laneWidth(size: MacSize | null, saving = false): 1 | 2 | 3 {
  if (!size || saving) return 1;
  // 8GB 라고 적힌 Mac 도 조금 모자라게 읽힐 수 있어 반올림한다.
  const fit = Math.floor(Math.min(size.cores / LANE.coresPerJob, Math.round(size.memoryBytes / LANE.memoryPerJob * 10) / 10));
  return Math.min(LANE.widest, Math.max(1, fit)) as 1 | 2 | 3;
}

/**
 * 고르지 않은 서버에서 줄을 켤 크기인가. 흉내(scripts/lane-sim.ts)에서 '줄 끔'보다 늦게 끝나지 않은 크기만이다: 두 일이 함께 들어가지 않는 메모리(8GB 급).
 * 16GB 는 메모리가 넘칠 때 얼마나 느려지는지에 따라 갈리고, 64GB 는 조금 늦어진다. 그 크기에서는 사람이 켠다.
 */
export function laneDefaultOn(size: MacSize): boolean { return size.memoryBytes < 1.5 * LANE.memoryPerJob; }

export function diskShort(load: MacLoad): boolean { return load.freeDisk !== null && load.freeDisk < LANE.diskLeft && (load.freeDiskBytes ?? 0) < LANE.diskEnough; }

/**
 * 둘째 일부터: 메모리와 저장 공간에 여유가 남았는가. 남았으면 null. CPU 는 보지 않는다: 함께 돌면 저마다 느려질 뿐 하는 일의 양은 같고, 바쁘다고 세워 두면
 * 앞의 일이 쓰지 않는 코어가 논다(흉내에서 CPU 를 보면 끝나는 시각이 3~14% 늦었다). 화면과 폰 연결이 버벅이지 않는 것은 수의 상한과 낮은 우선순위가 맡는다.
 */
export function shortOf(load: MacLoad | null, width: number): LaneReason | null {
  if (!load || (load.pressure === null && load.freeMemory === null)) return "busy";
  if ((load.pressure ?? 1) > 1 || (load.freeMemory !== null && load.freeMemory < 1 / (width + 1) / 2)) return "memory";
  return diskShort(load) ? "disk" : null;
}
/** 지금 한 번에 돌릴 무거운 일의 수. 둘째를 시작하지 않을 여유면 하나다. PM 에게 보인다(mac-facts.ts). */
export function laneRoom(load: MacLoad | null, width: number): number { return width > 1 && shortOf(load, width) ? 1 : width; }

const counted = (item: LaneItem, now: number): boolean => item.startedAt !== null && now - item.startedAt < item.maxMs;
/** 전에 너무 오래 걸린 재기는 비워 주지 않는다. */
const clears = (item: LaneItem): boolean => item.kind === "alone" && (item.typicalMs ?? 0) <= LANE.aloneMs;

/** 기다리는 것을 차례대로: 상한의 절반을 넘게 기다린 것, 대표가 직접 쓴 글의 일, 온 차례. 한 프로젝트가 alone 을 이어서 하면 다른 프로젝트가 먼저다. */
export function laneOrder(input: Pick<LaneInput, "now" | "items" | "lastAlone">, waitMs: number = LANE.waitMs): LaneItem[] {
  const waiting = input.items.filter(item => item.startedAt === null);
  const rank = new Map(waiting.map(item => {
    const again = item.kind === "alone" && input.lastAlone !== null && item.projectId === input.lastAlone && waiting.some(other => other.projectId !== item.projectId);
    return [item.id, again ? 3 : input.now - item.since >= waitMs / 2 ? 0 : item.owner ? 1 : 2] as const;
  }));
  return waiting.sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || a.since - b.since);
}

export function planLane(input: LaneInput, waitMs: number = LANE.waitMs): LanePlan {
  const { now, load } = input, order = laneOrder(input, waitMs), start: LaneStart[] = [], why = new Map<string, LaneReason>();
  const active = input.items.filter(item => counted(item, now)), width = input.slots ?? laneWidth(input.size, load?.saving ?? false);
  // 최대 시간이 지나도록 도는 일이 있으면 어차피 혼자 돌 수 없다. 비우지 않고 보통의 차례로 돌린 뒤 겹쳤다고 적는다.
  const crowd = input.items.some(item => item.kind !== "mid" && item.startedAt !== null && !counted(item, now));
  let lastStart = input.lastStartAt, clearing = false;
  const go = (item: LaneItem, extra: Partial<LaneStart> = {}) => { start.push({ id: item.id, late: false, ...extra }); active.push({ ...item, startedAt: now }); if (item.kind !== "mid") lastStart = now; };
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
    const used = active.filter(one => one.kind !== "mid").length;
    if (used && used >= width) { why.set(item.id, "ahead"); continue; }
    if (used && input.slots === null) {
      const short = lastStart !== null && now - lastStart < LANE.settleMs ? "busy" as const : shortOf(load, width);
      if (short) { why.set(item.id, short); continue; }
    }
    go(item);
  }
  return { line: order.map(item => item.id), start, why };
}

/** <run>/build 안의 표시 파일: 혼자 돌아야 하는 일이 기다리거나 돌고 있다. 줄이 만들고 훅(runner/build-hook.ts)이 본다. */
export const ALONE_FLAG = "alone";
