// 0.4.0: 찾기(recall)를 켠 판의 이어받기. 예전 글(secretary-conversation.ts handoverText)과 다른 것:
// - 날짜가 바뀔 때 '12-22(화)' 줄을 넣는다. 대표의 말은 200자까지 싣는다.
// - 최근 12줄을 먼저 넣고, 남은 자리에 앞선 대표의 말만 7일 전까지 거슬러 넣는다. 모두 4,000자까지.
// - 압축 뒤에도 한 번 싣는다. 여기 없는 것은 recall 로 찾으라고 한다.
import { endedMark } from "./decision-retire.ts";
import { bracketed, clockTime, dayText } from "./delivery-text.ts";
import { recallable } from "./recall-cuts.ts";
import { spokenNow } from "./schedule-consent.ts";
import { clipLine } from "./secretary-book.ts";
import type { Store } from "./store.ts";

export const LONG_HANDOVER = { max: 4_000, recent: 12, ownerChars: 200, chars: 120, days: 7 } as const;

export interface HandoverRow { id: string; at: string; mine: number; member_id: string | null; who: string; kind: string; title: string; body: string; recall_cuts_json?: string | null }
export interface HandoverParts {
  head: string;
  compacted: boolean;
  /** 최근 대화와, 비서가 없던 동안의 대화. 오래된 것부터이고 이미 가린 글이다. */
  recent: readonly HandoverRow[];
  away: readonly HandoverRow[];
  exclude: ReadonlySet<string>;
  /** 결정 기록 머리와 끝 줄. */
  tail: readonly string[];
  label(row: HandoverRow): string;
  said(row: HandoverRow): string;
}

/** 이 글보다 앞선 대표의 말(예약으로 들어온 글은 뺀다). 새것부터. */
function earlierOwnerWords(store: Pick<Store, "db">, projectId: string, before: string, skip: ReadonlySet<string>, now: number): HandoverRow[] {
  const since = new Date(now - LONG_HANDOVER.days * 86_400_000).toISOString();
  return (store.db.query(`SELECT * FROM messages WHERE project_id = ? AND channel IS NULL AND mine = 1 AND at >= ? AND at <= ?${spokenNow(store.db)} ORDER BY at DESC, rowid DESC LIMIT 200`).all(projectId, since, before) as HandoverRow[])
    .filter(row => !skip.has(row.id)).flatMap(row => { const left = recallable(row); return left ? [{ ...row, ...left }] : []; });
}

export function longHandover(store: Pick<Store, "db" | "getSettings">, projectId: string, parts: HandoverParts, now = Date.now()): string {
  const line = (row: HandoverRow) => `- ${clockTime(row.at)} ${parts.label(row)}: ${bracketed(clipLine(parts.said(row), row.mine === 1 ? LONG_HANDOVER.ownerChars : LONG_HANDOVER.chars))}${row.mine === 1 ? endedMark(store, projectId, { kind: "message", id: row.id }) : ""}`;
  const lines = (rows: readonly HandoverRow[]) => rows.flatMap((row, i) => { const day = dayText(row.at); return i && dayText(rows[i - 1]!.at) === day ? [line(row)] : [day, line(row)]; });
  const render = (recent: readonly HandoverRow[], away: readonly HandoverRow[]) => [
    `${parts.head} ${parts.compacted ? "압축 뒤라 흐려졌을 수 있는" : "새로 이어받은 세션이라 서버가"} 앞 대화를 ${parts.compacted ? "서버가 다시 " : ""}옮겨 붙였다(대표 말 아님). 이어받았다고 말하지 않는다. 여기 없는 지난 일은 추측하지 않고 \`recall\`로 찾는다.`,
    ...recent.length ? ["대표 칸 최근 대화(오래된 것부터):", ...lines(recent)] : [],
    ...away.length ? ["비서가 없던 동안 대표↔총괄 대화(최근 10개):", ...lines(away)] : [],
    ...parts.tail,
  ].join("\n");
  let recent = parts.recent.slice(-LONG_HANDOVER.recent), away = [...parts.away], text = render(recent, away);
  while (text.length > LONG_HANDOVER.max && recent.length + away.length) {
    if (recent.length) recent = recent.slice(1); else away = away.slice(1);
    text = render(recent, away);
  }
  if (recent.length < Math.min(parts.recent.length, LONG_HANDOVER.recent)) return text;
  const first = recent[0] ?? away[0], shown = new Set([...parts.exclude, ...recent.map(r => r.id), ...away.map(r => r.id)]);
  if (first) for (const row of earlierOwnerWords(store, projectId, first.at, shown, now)) {
    const more = render([row, ...recent], away);
    if (more.length > LONG_HANDOVER.max) break;
    recent = [row, ...recent]; text = more;
  }
  return text;
}
