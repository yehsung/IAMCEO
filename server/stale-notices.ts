// 0.3.5: 깨우지 않는 알림(wake=0)은 받는 팀장이 다음에 일할 때 함께 들어간다. 오래 쉰 팀장에게는 몇 주 치가 쌓여, 끝난 일의 옛 소식이 새 지시 앞에
// 새 소식처럼 붙었다. 봉투를 만들 때 여기서 고른다: 대신할 새 글이 있거나 이미 끝난 일의 알림은 빼고, 오래된 소식은 뺐다고 한 줄로 밝힌다.
// 어떤 종류를 빼도 되는지 아는 것만 뺀다(진행 보고·할 일 알림). 대표가 마친 할 일(todo_done)에는 대표가 적은 답·첨부가 실리고 board 는 그것을 보여 주지 않는다. 그 글과 대표 답·규칙·설정·병렬·압축 안내처럼 읽어야 할 수 있는 글은 오래됐어도 싣고, 오래된 글임을 밝힌다.
// 상태가 없는 순수 함수만 둔다. 거두기와 기록은 Orchestrator.tidyWaitingNotices 가 한다.
import type { Delivery } from "../shared/types.ts";
import { formatSystem } from "./delivery-text.ts";

/** 이만큼 넘게 기다린 깨우지 않는 알림은 오래된 것으로 본다. */
export const STALE_NOTICE_MS = 7 * 86_400_000;

type Notice = Pick<Delivery, "id" | "kind" | "text" | "wake" | "urgent" | "attempts" | "refType" | "createdAt">;

/** 며칠째 열린 할 일 안내(BoardHygiene.checkStaleTodos 가 만든 글)면 그 할 일의 id. */
export function reminderTodoId(d: Pick<Delivery, "kind" | "wake" | "text">): string | null {
  if (d.kind !== "system" || d.wake) return null;
  return /^\[시스템\] (?:네가 부탁한 )?대표의 할 일 #(\S+) '.*' 이 \d+일째 열려 있다\./u.exec(d.text)?.[1] ?? null;
}

export interface NoticeTidy {
  /** 싣지 않을 것. superseded: 같은 알림의 더 새 글이 있다. closed: 그 할 일이 닫혔다. old: 오래된 진행 보고·할 일 알림. */
  drop: { id: string; why: "superseded" | "closed" | "old" }[];
  /** 싣지만 오래된 것(만든 때). */
  aged: string[];
}

export function tidyNotices(pending: readonly Notice[], options: { now: number; todoOpen: (id: string) => boolean; configHandoff: (text: string) => boolean }): NoticeTidy {
  const drop: NoticeTidy["drop"] = [], aged: string[] = [];
  // 뒤에서부터 본다: 같은 알림은 마지막 것만 남는다.
  const seen = new Set<string>();
  for (const d of [...pending].reverse()) {
    if (d.wake || d.urgent) continue;
    const todo = reminderTodoId(d), key = todo ? `todo:${todo}` : d.kind === "system" && options.configHandoff(d.text) ? "config" : null;
    const newest = key === null || !seen.has(key);
    if (key) seen.add(key);
    // 한 번이라도 넣어 본 글은 받았을 수도 있다. 전달 확인이 맡는다.
    if (d.attempts > 0) continue;
    if (!newest) { drop.push({ id: d.id, why: "superseded" }); continue; }
    if (todo && !options.todoOpen(todo)) { drop.push({ id: d.id, why: "closed" }); continue; }
    if (options.now - Date.parse(d.createdAt) <= STALE_NOTICE_MS) continue;
    if (todo || d.kind === "report" || (d.kind === "system" && d.refType === "todo")) drop.push({ id: d.id, why: "old" });
    else aged.push(d.createdAt);
  }
  return { drop: drop.reverse(), aged: aged.reverse() };
}

const HEAD = formatSystem("기다리던 지난 알림: ");
export function isTidyNote(d: Pick<Delivery, "kind" | "text">): boolean { return d.kind === "system" && d.text.startsWith(HEAD); }

/** AI 에게 가는 한 줄(봉투 맨 앞). 밝힐 것이 없으면 null. 더 새 글로 대신한 것은 그 글이 실려 있으니 말하지 않는다. */
export function tidyNote(tidy: NoticeTidy): string | null {
  const old = tidy.drop.filter(item => item.why === "old").length, parts: string[] = [];
  if (old) parts.push(`${STALE_NOTICE_MS / 86_400_000}일 넘게 기다린 진행 보고·할 일 알림 ${old}건은 싣지 않았습니다. 지금 상태는 board 로 보세요.`);
  if (tidy.aged.length) {
    const first = new Date(Math.min(...tidy.aged.map(at => Date.parse(at))));
    parts.push(`이 글과 함께 온 알림 가운데 ${tidy.aged.length}건은 ${STALE_NOTICE_MS / 86_400_000}일 넘게 기다린 것입니다(가장 오래된 것 ${first.getMonth() + 1}월 ${first.getDate()}일). 지금 판이나 새 지시와 다르면 그쪽이 맞습니다.`);
  }
  return parts.length ? HEAD + parts.join(" ") : null;
}
