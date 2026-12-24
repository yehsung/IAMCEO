// 0.4.0(S7): PR 카드(server_cards kind pr)를 대표가 눌렀을 때 하는 일. 카드의 커밋을 PR 의 브랜치로 올리고, 처음이면 PR 을 만든다. 합치기는 GitHub 에서 한다.
// 올리는 규칙은 cards/push.ts 와 같다. 커밋은 올라갔는데 PR 을 만들지 못했으면 실패로 적고 총괄에게 알린다: 새 카드는 그 브랜치를 이어 쓰고, 이미 올라간 커밋은 다시 올리지 않는다.
import { textRef } from "../../shared/server-text.ts";
import { type GitHubLink, pullUrl } from "../github-link.ts";
import type { ServerCard, ServerCardHandler, ServerCardOutcome } from "../server-cards.ts";
import { cardEnds, uploadCard } from "./push.ts";

type Card = ServerCard<"pr">;
export function prCardHandler(link: GitHubLink): ServerCardHandler<"pr"> {
  const { store } = link.host;
  const nameOf = (card: Card) => card.target.number ? `PR #${card.target.number}` : card.target.title;
  const finish = (card: Card, number: number, ends: ReturnType<typeof cardEnds<"pr">>): ServerCardOutcome<"pr"> => {
    const { repo, branch, sha, title, worktreeId, base } = card.target, url = pullUrl(repo, number), wt = worktreeId ? store.getWorktree(worktreeId) : null;
    link.watch.track({ project_id: card.projectId, kind: "pr", repo, sha, branch, number, url, title, member_id: wt?.memberId ?? null, worktree_id: worktreeId, ...(base ? { base } : {}) });
    ends.done(url);
    return { state: "done", result: { number, url } };
  };
  return {
    kind: "pr",
    async run(card) {
      const { target } = card, ends = cardEnds(link, card, nameOf(card)), wt = target.worktreeId ? store.getWorktree(target.worktreeId) : null;
      if (!wt || wt.projectId !== card.projectId || !["active", "kept"].includes(wt.state)) return ends.fail("worktree_not_found");
      if (target.number) {
        const pull = await link.pull(target.repo, target.number);
        if (pull === "offline") return ends.again(textRef("card.github_offline"));
        if (pull.state !== "open") {
          link.watch.ended(card.projectId, target.repo, pull);
          return pull.state === "merged" ? ends.fail("github_pr_closed", link.say(textRef("github.merged_first", { number: String(target.number) }))) : ends.fail("github_pr_closed");
        }
      }
      const stopped = await uploadCard(link, card, wt.branch, ends);
      if (stopped) return stopped;
      const number = target.number ?? await link.createPr(target);
      if (number) return finish(card, number, ends);
      return ends.fail("github_pr_failed");
    },
    async recover(card) {
      const { target } = card, ends = cardEnds(link, card, nameOf(card));
      if (await link.ref(target.repo, target.branch) === target.sha) {
        // 만든 뒤 서버가 꺼진 사이에 합쳐졌을 수도 있으므로 열려 있는지는 보지 않는다.
        const pulls = target.number ? [] : await link.pullsOf(target.repo, target.branch), found = target.number ?? (pulls === "offline" ? null : pulls.find(pull => pull.head === target.sha)?.number);
        if (found) return finish(card, found, ends);
      }
      return ends.again(textRef("card.github_restarted"));
    },
  };
}
