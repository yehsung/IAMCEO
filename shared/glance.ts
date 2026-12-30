// 0.3.4: 위젯과 잠금화면 실시간 표시(Live Activity)가 쓰는 한 묶음의 모양. GET /api/glance, PUT·DELETE /api/glance/push.
// 네이티브 사본: native 의 Glance·GlanceActivityAttributes. 칸 이름을 바꾸면 양쪽 시험이 같이 깨져야 한다(tests/glance.test.ts 의 고정 예).
// 메일·계정·경로·명령 원문·비밀값은 싣지 않는다(server/glance.ts 가 거른다). 사람이 읽는 이름표는 앱이 만든다.
import type { CliProvider, HostMemoryPressure } from "./types.ts";
import type { PushEnvironment } from "./push.ts";

export type GlanceItemState = "waiting" | "blocked" | "working";
export interface GlanceItem {
  /** 결재면 결재 ID, 아니면 직원 ID. 한 묶음 안에서 겹치지 않는다. */
  id: string;
  /** 앱에 보이는 직원 이름 그대로. */
  name: string;
  project: string;
  /** 하는 일(답할 것이면 결재 제목) 한 줄, 80자까지. 모르면 빈 글. */
  doing: string;
  state: GlanceItemState;
  /** 이 상태가 된 때(ISO). 모르면 null. */
  since: string | null;
}
export interface GlanceHost {
  name: string;
  /** 0~100, 소수 한 자리. */
  cpuPct: number | null;
  memUsedBytes: number | null;
  memTotalBytes: number;
  memPressure: HostMemoryPressure | null;
  /** 읽지 못하면 둘 다 null. */
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  battery: { percent: number; charging: boolean } | null;
}
export interface GlanceWork {
  /** 일하는 직원 수. 턴은 끝났지만 서브에이전트가 도는 직원도 센다(앱의 '일하는 중'과 같다). */
  working: number;
  /** 대표가 답할 것: 열린 결재 + 승인 창 앞 직원. 같은 승인의 카드가 있으면 한 번만 센다. */
  waiting: number;
  /** 답할 것 말고 다른 까닭으로 멈춘 직원(사용 한도·오류·설정 창). */
  blocked: number;
  /** 다음 지시를 기다리는(쉬는 중) 직원. 잠든 직원은 세지 않는다. */
  resting: number;
  /** 가장 최근에 움직인 프로젝트의 지금 상황 한 줄, 120자까지. */
  headline: string | null;
  /** 많아야 6. 답할 것 → 막힘 → 일하는 중, 그 안에서는 새것 먼저. 답할 것에 나온 직원은 다시 싣지 않는다. */
  items: GlanceItem[];
  /** 0.5.1: 대표가 시킨 일 가운데 앞의 두 줄에 없는 남은 일 수. 일이 여럿인 요청이 하나도 없거나(하나씩만 시켰으면 요청이 여럿이어도) 0 이면 싣지 않는다. */
  more?: number;
}
/** AI 계정 한도의 창 하나. 쓴 만큼(%)이고 소수일 수 있다. 초기화 시각을 모르면 null. */
export interface GlanceLimit { usedPct: number; resetsAt: string | null; observedAt: string }
/** 그 창이 없으면 null. 둘 다 없는 CLI 는 싣지 않는다. */
export interface GlanceLimits { cli: CliProvider; five: GlanceLimit | null; week: GlanceLimit | null }
/** limits: Claude → Codex → Gemini. 실시간 표시(content-state)에는 싣지 않는다. */
export interface Glance { observedAt: string; host: GlanceHost; work: GlanceWork; limits: GlanceLimits[] }

export const GLANCE_ITEM_LIMIT = 6;
export const GLANCE_HEADLINE_MAX = 120;
export const GLANCE_DOING_MAX = 80;
export const GLANCE_NAME_MAX = 40;

// ---- 실시간 표시(Live Activity) ----
/** Swift 구조체 이름과 글자까지 같아야 한다(push 로 시작할 때 aps.attributes-type). */
export const GLANCE_ACTIVITY_TYPE = "GlanceActivityAttributes";
export const GLANCE_ACTIVITY_ITEM_LIMIT = 3;
/** 활동이 떠 있는 동안 바뀌지 않는 값. 시각은 모두 유닉스 초(정수): Swift 에서는 Int 로 받는다(Date 로 받으면 풀리지 않는다). */
export interface GlanceActivityAttributes { serverId: string; host: string; startedAt: number }
export interface GlanceActivityItem { id: string; name: string; project: string; doing: string; state: GlanceItemState; since: number | null }
/** 모르는 값은 null 로 싣는다(칸은 늘 있다). */
export interface GlanceActivityState {
  observedAt: number;
  /** 0~100 정수. */
  cpuPct: number | null;
  memPct: number | null;
  memPressure: HostMemoryPressure | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  working: number;
  waiting: number;
  blocked: number;
  resting: number;
  headline: string | null;
  /** 많아야 3. */
  items: GlanceActivityItem[];
  /** 0.5.1: GlanceWork.more 그대로. 없으면 칸이 없다(다른 칸과 달리 null 로 싣지 않는다). */
  more?: number;
}

function unixSeconds(iso: string): number | null {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.floor(at / 1000) : null;
}
/** Glance → content-state. 앱이 Activity.request 로 직접 시작할 때도 같은 셈을 쓴다(CONTRACT). */
export function glanceActivityState(glance: Glance): GlanceActivityState {
  const { host, work } = glance;
  const clamp = (value: number) => Math.round(Math.min(Math.max(value, 0), 100));
  return {
    observedAt: unixSeconds(glance.observedAt) ?? 0,
    cpuPct: host.cpuPct === null ? null : clamp(host.cpuPct),
    memPct: host.memUsedBytes === null || !(host.memTotalBytes > 0) ? null : clamp(host.memUsedBytes / host.memTotalBytes * 100),
    memPressure: host.memPressure,
    diskFreeBytes: host.diskFreeBytes,
    diskTotalBytes: host.diskTotalBytes,
    working: work.working, waiting: work.waiting, blocked: work.blocked, resting: work.resting,
    headline: work.headline,
    items: work.items.slice(0, GLANCE_ACTIVITY_ITEM_LIMIT).map(item => ({ id: item.id, name: item.name, project: item.project, doing: item.doing,
      state: item.state, since: item.since === null ? null : unixSeconds(item.since) })),
    ...(work.more ? { more: work.more } : {}),
  };
}

// ---- 토큰 등록 ----
/** widget: 위젯 푸시(iOS 26+). activity: 떠 있는 활동의 갱신 토큰. activity_start: push 로 여는 토큰(iOS 17.2+). */
export const GLANCE_PUSH_KINDS = ["widget", "activity", "activity_start"] as const;
export type GlancePushKind = (typeof GLANCE_PUSH_KINDS)[number];
export interface GlancePushRegisterReq {
  /** 이 iPhone 의 기기 ID(UUID). 알림 등록(PUT /api/push/devices/:id)의 그 ID 를 앱과 확장이 같이 쓴다. */
  deviceId: string;
  kind: GlancePushKind;
  /** 16진수 글자. */
  token: string;
  environment: PushEnvironment;
  /** activity 일 때만, 그때는 꼭. Activity.id. */
  activityId?: string;
  /** activity 일 때만, 그때는 꼭. attributes.startedAt(유닉스 초). */
  activityStartedAt?: number;
}
/** superseded: 이 기기에 더 새 활동이 이미 등록돼 있다. 저장하지 않았으니 앱은 이 활동을 바로 끝낸다. */
export interface GlancePushRegisterResult { state: "registered" | "superseded" }
export interface GlancePushRemoveResult { ok: true; removed: number }
