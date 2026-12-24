// 0.4.0: 사이트 로그인 카드(server_cards kind site_login). 새 앱은 /api/site-logins 로 끝내고, 여기는 옛 앱이 '로그인했어요'를 눌렀을 때의 길이다:
// Mac 에서 직접 로그인한 것을 확인해 됐으면 끝내고, 아니면 카드를 다시 연다. '이번엔 안 할래요'는 보통 결재처럼 부탁한 팀장에게 간다.
import { textRef } from "../../shared/server-text.ts";
import type { ServerCardHandler } from "../server-cards.ts";
import type { SiteLogins } from "../site-login/sessions.ts";

export function siteLoginCardHandler(logins: Pick<SiteLogins, "answered">): ServerCardHandler<"site_login"> {
  // 확인하던 중에 서버가 꺼졌으면 확인한 것이 없다. 다시 누르게 한다.
  return { kind: "site_login", run: card => logins.answered(card), recover: async () => ({ state: "changed", reason: textRef("card.site_login_restarted") }) };
}
