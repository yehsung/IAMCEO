// 0.5.0: PM 이 일을 나눌 때 보는 이 Mac 의 사실. 도구를 따로 부르지 않아도 두 자리에 저절로 보인다: roster 답의 첫 줄(크기·여유·한 번에 돌릴 수)과,
// 바쁠 때만 봉투에 실리는 한 줄(도는 일·기다리는 일). 같은 내용을 두 번 싣지 않는다.
//
// 다른 프로젝트의 일은 갈래와 분만 보인다. 이름·명령·프로젝트·팀장은 어떤 자리에도 싣지 않는다.
import type { Delivery, Member } from "../shared/types.ts";
import type { BuildLane, LaneView } from "./build-lane.ts";
import { formatSystem } from "./delivery-text.ts";
import { diskShort, LANE, LANE_WHY } from "./lane-rules.ts";
import { buildLane } from "./lane-registry.ts";
import type { Store } from "./store.ts";

const HEAD = "이 Mac";
const GB = 1024 ** 3;
/** 이 글을 받는 턴에서 일을 나눈다. */
const DIVIDES = new Set<Delivery["kind"]>(["request", "user_message", "answer", "report"]);

/** 남의 일에 보이는 말. */
function kindWord(view: Pick<LaneView, "kind" | "label">): string {
  if (view.kind === "alone") return "재기";
  return view.kind === "mid" || /test|시험|검사/i.test(view.label) ? "시험" : "빌드";
}
const minutes = (ms: number) => ms < 60_000 ? "방금 시작" : `${Math.floor(ms / 60_000)}분째`;
const usual = (view: LaneView) => view.typicalMs === null ? "" : `·보통 ${Math.max(1, Math.round(view.typicalMs / 60_000))}분`;

type Facts = NonNullable<ReturnType<BuildLane["facts"]>>;
/** 모자란 것. 차례를 정하는 규칙과 같은 판정이라(laneRoom), 여기 적히면 한 번에 하나다. */
const scarce = ({ load, room }: Facts): string => [room.short === "memory" ? LANE_WHY.memory : "", load && diskShort(load) ? `저장 공간 ${Math.max(1, Math.round(load.freeDisk! * 100))}% 남음` : ""].filter(Boolean).join("·");

/** roster 답의 첫 줄(60자 안). 줄이 꺼져 있어도 준다: PM 은 이 수에 맞춰 나눈다. 크기를 모르면 null. */
export function macRosterLine(store: Pick<Store, "db">): string | null {
  const facts = buildLane(store)?.facts();
  if (!facts?.size) return null;
  const { size, load, room: { count } } = facts, cpu = load?.cpuPct ?? null;
  const room = scarce(facts) || (cpu === null ? "여유 모름" : `${cpu > 75 ? "바쁨" : "여유 있음"}(CPU ${Math.round(cpu)}%)`);
  return `${HEAD}: ${size.cores}코어·${Math.round(size.memoryBytes / GB)}GB · ${room} · 무거운 일은 한 번에 ${count}개까지`;
}

/** roster 의 mac 칸: 그 팀장이 줄에 선 일이나 돌고 있는 일. 없으면 null. */
export function macJobOf(store: Pick<Store, "db">, memberId: string): string | null {
  const facts = buildLane(store)?.facts();
  const running = facts?.running.find(view => view.memberId === memberId), waiting = facts?.waiting.find(view => view.memberId === memberId);
  if (running) return `${running.handed ? "맡긴 일" : "빌드"} 도는 중 ${minutes(running.forMs)}: ${running.label}`;
  return waiting ? `차례 기다림 ${minutes(waiting.forMs)}: ${waiting.label}` : null;
}

/** 비서의 판 요약에 붙는 말. 맡긴 일이 도는 팀장은 턴이 끝나 쉬는 것처럼 보여도 일이 남았다. */
export function macBoardNote(store: Pick<Store, "db">, memberId: string): string {
  const facts = buildLane(store)?.facts();
  if (facts?.running.some(view => view.memberId === memberId && view.handed)) return "맡긴 빌드·시험이 도는 중";
  return facts?.waiting.some(view => view.memberId === memberId) ? "빌드 차례 기다림" : "";
}

function busyLine(store: Pick<Store, "db">, projectId: string): { text: string; key: string } | null {
  const facts = buildLane(store)?.facts();
  if (!facts?.on) return null;
  const heavy = facts.running.filter(view => view.kind !== "mid"), short = scarce(facts), oldest = facts.waiting.reduce<LaneView | null>((old, view) => old && old.forMs >= view.forMs ? old : view, null);
  if (!heavy.length && !facts.waiting.length && !short) return null;
  const own = heavy.filter(view => view.projectId === projectId), others = heavy.filter(view => view.projectId !== projectId);
  const groups = (time: boolean) => [
    ...own.slice(0, 2).map(view => `${[...view.label].slice(0, 24).join("")}${time ? ` ${minutes(view.forMs)}` : ""}${usual(view)}`), ...(own.length > 2 ? [`그 밖 ${own.length - 2}`] : []),
    ...(others.length ? [`다른 프로젝트 ${others.length} — ${others.slice(0, 2).map(view => `${kindWord(view)}${time ? ` ${minutes(view.forMs)}` : ""}`).join(", ")}`] : []),
  ].join(", ");
  const line = (time: boolean) => [...(heavy.length ? [`도는 무거운 일 ${heavy.length}(${groups(time)})`] : []), ...(facts.waiting.length ? [`기다림 ${facts.waiting.length}${oldest && oldest.forMs >= LANE.longMs ? `(가장 오래${time ? ` ${minutes(oldest.forMs)}` : ""}, ${LANE_WHY[oldest.reason ?? "ahead"]})` : ""}`] : []), ...(short ? [short] : [])].join(" · ");
  return { text: line(true), key: line(false) };
}

/** 앞에 실은 줄(PM 마다). 분만 바뀐 줄을 거듭 싣지 않는다. 서버가 다시 뜨면 한 번 더 싣는다. */
const said = new WeakMap<Store["db"], Map<string, string>>();
/** PM 에게 일을 나눌 글을 보낼 때 부른다. 이 Mac 이 바쁘거나 모자랄 때만 깨우지 않는 한 줄을 만들어 돌려준다. */
export function takeMacNotice(store: Store, member: Member, fresh: readonly Delivery[]): Delivery | null {
  if (member.kind !== "conductor" || !fresh.some(d => DIVIDES.has(d.kind))) return null;
  try {
    const line = busyLine(store, member.projectId), memory = said.get(store.db) ?? new Map<string, string>();
    said.set(store.db, memory);
    if (!line) { memory.delete(member.id); return null; }
    if (memory.get(member.id) === line.key) return null;
    memory.set(member.id, line.key);
    const at = new Date(), clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    return store.enqueue({ projectId: member.projectId, memberId: member.id, kind: "system", text: formatSystem(`${HEAD}(${clock}): ${line.text}`), wake: false });
  } catch (error) { console.warn("[mac] 이 Mac 의 상태를 싣지 못했습니다:", (error as Error).message); return null; }
}
