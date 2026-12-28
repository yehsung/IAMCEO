// 0.4.0 비서 없이 쓰던 프로젝트를 이어받은 비서의 첫 이어받기 글에만 싣는 것: 대표의 열린 할 일, 진행판의 진행 중·예정, 총괄이 아직 끝내지 않은 대표 글.
// 최근 대화가 몇 줄로 잘려도 비서가 지난 일을 모르지 않게 한다. 열린 결재와 팀은 같은 봉투의 판 요약에 있다.
import type { Member } from "../shared/types.ts";
import { bracketed, clockTime, dayText } from "./delivery-text.ts";
import { recallable } from "./recall-cuts.ts";
import type { SecretaryAdoption } from "./secretary-carry.ts";
import { clipLine } from "./secretary-book.ts";
import type { Store } from "./store.ts";
import { NOT_AI_NOTICE } from "./secretary-ai-text.ts";

export interface HandoverRow { id: string; at: string; mine: number; member_id: string | null; who: string; kind: string; title: string; body: string; recall_cuts_json?: string | null }

/** 한 묶음에 싣는 줄. 대화처럼 줄이지 않으므로 아주 긴 목록만 여기서 자른다. */
const MAX = 40;

const list = (head: string, items: readonly string[]): string[] =>
  items.length ? [`${head} ${items.length}:`, ...items.slice(0, MAX).map(item => `· ${item}`), ...items.length > MAX ? [`· 외 ${items.length - MAX}개(board)`] : []] : [];

/** 전환 뒤 이 비서가 아직 한 번도 말하지 않았을 때만. 서버가 대신 쓴 첫 인사는 세지 않는다. */
export function adoptedHandoverLines(store: Store, secretary: Pick<Member, "id" | "projectId">, adoption: SecretaryAdoption): string[] {
  const { projectId } = secretary;
  if (store.db.query(`SELECT 1 FROM messages WHERE project_id = ? AND member_id = ? AND at >= ? AND id <> ? AND ${NOT_AI_NOTICE} LIMIT 1`).get(projectId, secretary.id, adoption.at, adoption.greetingId ?? "")) return [];
  const work = store.listWork(projectId);
  const left = adoption.settledAt ? [] : adoption.carried.flatMap(id => {
    const row = store.db.query<HandoverRow, [string]>("SELECT * FROM messages WHERE id = ?").get(id), said = row && recallable(row);
    return row && said ? [`${dayText(row.at)} ${clockTime(row.at)} ${bracketed(clipLine(said.body, 200))}`] : [];
  });
  return [
    ...list("대표의 안 끝난 할 일", store.listTodos(projectId).filter(t => !t.done).map(t => bracketed(clipLine(t.title, 80)))),
    ...list("진행판의 진행 중", work.filter(w => w.sec === "doing").map(w => bracketed(clipLine(w.title, 80)))),
    ...list("진행판의 예정", work.filter(w => w.sec === "next").map(w => bracketed(clipLine(w.title, 80)))),
    ...list(adoption.legacyLead ? "총괄이 멈춰 아직 답하지 못한 대표 글" : "총괄이 먼저 받아 답하는 중인 대표 글(답은 총괄이 이 대화에 직접 남긴다. 다시 맡기지 않는다)", left),
  ];
}
