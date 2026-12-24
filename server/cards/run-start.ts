// 0.4.0(S9): 프로그램 켜기 카드(server_cards kind run_start). 대표가 '켜기'를 누르면 카드에 보인 명령·폴더 그대로일 때만 켠다.
// 카드를 올리는 일과 '켜지 않기'를 맞추는 일은 runs.ts 가 한다. 답은 보통 결재처럼 팀장에게도 간다.
import type { ProgramRuns } from "../runs.ts";
import type { ServerCardHandler } from "../server-cards.ts";

export function runStartCardHandler(runs: Pick<ProgramRuns, "approved" | "approvedBefore">): ServerCardHandler<"run_start"> {
  return { kind: "run_start", run: card => runs.approved(card), recover: card => runs.approvedBefore(card) };
}
