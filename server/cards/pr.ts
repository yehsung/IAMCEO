// 0.4.0(S7): PR 카드(server_cards kind pr)를 대표가 눌렀을 때 하는 일. 카드의 커밋을 PR 의 브랜치로 올리고, 처음이면 PR 을 만든다. 합치기는 GitHub 에서 한다.
// 올리는 규칙은 cards/push.ts 와 같다. 커밋은 올라갔는데 GitHub 이 PR 만들기를 거절했으면 실패로 적고 까닭을 총괄에게 알린다: 새 카드는 그 브랜치를 이어 쓰고, 이미 올라간 커밋은 다시 올리지 않는다.
// 만들어졌는지 모르면 카드를 다시 연다: 다시 누르면 그 PR 을 찾아 쓴다. 이어 올린 커밋은 PR 이 그사이 닫히거나 합쳐졌으면 PR 에 들어가지 않으므로 올린 뒤에도 본다.
import { ERROR_CODES } from "../../shared/error-codes.ts";
import { textRef } from "../../shared/server-text.ts";
import { type GitHubLink, type Pull, pullUrl } from "../github-link.ts";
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
  /** 이미 있는 PR 에 올린 뒤: 커밋이 PR 에 들어갔는지 보고 끝맺는다. 열린 PR 의 끝은 올리고 1~2초 뒤에 바뀌므로 견주지 않는다. */
  const joined = async (card: Card, number: number, ends: ReturnType<typeof cardEnds<"pr">>): Promise<ServerCardOutcome<"pr">> => {
    const { repo, sha } = card.target, pull = await link.pull(repo, number);
    if (pull === "offline") return ends.again(await link.lost(card.projectId, card.target.repo));
    if (pull.state === "open") return finish(card, number, ends);
    return ended(card, pull, ends, pull.head === sha ? "" : link.say(textRef("github.pr_left_out", { number: String(number) })));
  };
  /** 닫혔거나 합쳐진 PR. 카드의 커밋까지 합쳐졌으면 다 된 것이다. */
  const ended = (card: Card, pull: Pull, ends: ReturnType<typeof cardEnds<"pr">>, first = ""): ServerCardOutcome<"pr"> => {
    if (pull.state === "merged" && pull.head === card.target.sha) return finish(card, pull.number, ends);
    link.watch.ended(card.projectId, card.target.repo, pull);
    return ends.fail("github_pr_closed", [first, pull.state === "merged" ? link.say(textRef("github.merged_first", { number: String(pull.number) })) : ERROR_CODES.github_pr_closed.ko].filter(Boolean).join(" "));
  };
  return {
    kind: "pr",
    async run(card) {
      const { target } = card, ends = cardEnds(link, card, nameOf(card)), wt = target.worktreeId ? store.getWorktree(target.worktreeId) : null;
      if (!wt || wt.projectId !== card.projectId || !["active", "kept"].includes(wt.state)) return ends.fail("worktree_not_found");
      if (target.number) {
        const pull = await link.pull(target.repo, target.number);
        if (pull === "offline") return ends.again(await link.lost(card.projectId, card.target.repo));
        if (pull.state !== "open") return ended(card, pull, ends);
      }
      const stopped = await uploadCard(link, card, wt.branch, ends);
      if (stopped) return stopped;
      if (target.number) return joined(card, target.number, ends);
      const made = await link.createPr(target);
      if (made === "unknown") return ends.again(await link.lost(card.projectId, card.target.repo));
      return "number" in made ? finish(card, made.number, ends) : ends.fail("github_pr_failed", `${ERROR_CODES.github_pr_failed.ko}${made.refused && ` (GitHub: ${made.refused})`}`);
    },
    async recover(card) {
      const { target } = card, ends = cardEnds(link, card, nameOf(card));
      if (await link.ref(target.repo, target.branch) === target.sha) {
        if (target.number) return joined(card, target.number, ends);
        // 만든 뒤 서버가 꺼진 사이에 합쳐졌을 수도 있으므로 열려 있는지는 보지 않는다.
        const pulls = await link.pullsOf(target.repo, target.branch), found = pulls === "offline" ? null : pulls.find(pull => pull.head === target.sha)?.number;
        if (found) return finish(card, found, ends);
      }
      return ends.again(textRef("card.github_restarted"));
    },
  };
}
