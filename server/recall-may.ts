// 0.4.0: 지난 기록 찾기(recall)를 받는 직원인가. 지침과 다시 열지 견주는 값(schedule-tool.ts)이 부르므로 가볍게 따로 둔다.
import type { Member } from "../shared/types.ts";
import { v040On } from "./project-flow.ts";
import type { Store } from "./store.ts";

/** 비서 모드가 켜진 프로젝트의 비서뿐이다(본사 AI 에게는 프로젝트의 기록을 주지 않는다). */
export function mayRecall(store: Store, member: Pick<Member, "kind" | "projectId">): boolean {
  return member.kind === "secretary" && v040On(store.db, "recall") && store.secretaryModeOn(member.projectId);
}
