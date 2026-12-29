// 0.5.0: GitHub 연결 카드(server_cards kind github_connect). 새 앱은 /api/github/login 으로 끝내고, 여기는 옛 앱이 '연결했어요'를 눌렀을 때의 길이다:
// 이미 연결돼 있으면 끝내고, 아니면 카드를 다시 연다. '연결하지 않기'는 보통 결재처럼 부탁한 직원에게 간다.
import { textRef } from "../../shared/server-text.ts";
import type { GithubConnect } from "../github-connect.ts";
import type { ServerCardHandler } from "../server-cards.ts";

export function githubConnectCardHandler(connect: Pick<GithubConnect, "answered" | "reopened">): ServerCardHandler<"github_connect"> {
  // 확인하던 중에 서버가 꺼졌으면 확인한 것이 없다. 카드를 다시 열고, 그사이 연결됐으면 reopened 가 끝낸다.
  return { kind: "github_connect", run: card => connect.answered(card), recover: async () => connect.reopened(textRef("card.site_login_restarted")) };
}
