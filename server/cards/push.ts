// 0.4.0(S7): 올리기 카드(server_cards kind push)를 대표가 눌렀을 때 하는 일. 카드를 올리는 일은 github-link.ts, 답을 받는 규칙은 server-cards.ts.
//
// - 카드는 커밋 하나(target.sha)의 허락이다. 그 뒤에 커밋이 늘었어도 카드의 커밋만 올린다. 브랜치가 되감겨 그 커밋이 빠졌으면 올리지 않는다.
// - GitHub 의 끝이나 저장소의 공개 여부가 카드와 달라졌으면 올리지 않고 카드를 다시 연다.
// - 결과는 GitHub 에서 다시 읽어 정한다. GitHub 에 닿지 못했으면 카드를 다시 연다: 다시 눌러도 이미 올라간 것은 또 올리지 않는다. 로그인이 풀린 것이면 GitHub 연결 카드도 함께 올린다.
import { ERROR_CODES, type ErrorCode } from "../../shared/error-codes.ts";
import { textRef, type ServerTextRef } from "../../shared/server-text.ts";
import { formatSystem } from "../delivery-text.ts";
import type { GitHubLink, Upload } from "../github-link.ts";
import type { ServerCard, ServerCardHandler, ServerCardOutcome } from "../server-cards.ts";
import { ApiError } from "../store.ts";

/** push·pr 카드가 함께 쓰는 끝맺음: 총괄을 깨워 알린다. */
export function cardEnds<K extends "push" | "pr">(link: GitHubLink, card: ServerCard<K>, what: string) {
  const wake = (ref: ServerTextRef, more = "") => link.host.wakeLead(card.projectId, formatSystem([link.say(ref), more].filter(Boolean).join(" ")));
  const params = { id: card.decisionId, what };
  return {
    done: (url: string) => wake(textRef("github.card_done", { ...params, url })),
    fail: (code: ErrorCode, text: string = ERROR_CODES[code].ko): ServerCardOutcome<K> => { wake(textRef("github.card_failed", params), text); return { state: "failed", errorCode: code }; },
    moved: (reason: ServerTextRef): ServerCardOutcome<K> => { wake(textRef("github.card_moved", params)); return { state: "changed", reason }; },
    again: (reason: ServerTextRef): ServerCardOutcome<K> => ({ state: "changed", reason }),
  };
}

/** 로그인에 workflow 권한이 없어 GitHub 이 거절했다(터미널에서 권한을 고르지 않고 로그인한 계정). 이미 연결되어 있으므로 앱에서 다시 연결해도 풀리지 않는다. */
const NO_WORKFLOW = /without [`'"]?workflow[`'"]? scope/i;
const WORKFLOW_HELP = ". 이 Mac 의 GitHub 로그인에 workflow 권한이 없어서다. 대표가 이 Mac 의 터미널에서 `gh auth refresh -h github.com -s workflow` 를 한 번 실행해야 풀린다고 알리고, 그 뒤에 카드를 다시 올린다";

/** 올리기 전의 확인과 올리기. 올라갔으면 null, 아니면 카드의 결과. */
export async function uploadCard<K extends "push" | "pr">(link: GitHubLink, card: ServerCard<K>, localBranch: string, ends: ReturnType<typeof cardEnds<K>>): Promise<ServerCardOutcome<K> | null> {
  const target = card.target as ServerCard<"push">["target"];
  let sent: Upload;
  try {
    const { project, repo } = await link.linked(card.projectId);
    if (repo !== target.repo) return ends.fail("github_repo_changed");
    if (!await link.stillThere(project, localBranch, target.sha)) return ends.moved(textRef("card.github_moved"));
    const open = await link.isPublic(repo);
    if (open === null) return ends.again(await link.lost(card.projectId, repo));
    if (open && target.public === false) return ends.moved(textRef("card.github_now_public"));
    sent = await link.upload(project, { repo, branch: target.branch, sha: target.sha, remoteSha: target.remoteSha });
  } catch (error) { if (error instanceof ApiError) return ends.fail(error.code, error.message); throw error; }
  if (sent.state === "done") return null;
  if (sent.state === "offline") return ends.again(await link.lost(card.projectId, target.repo));
  return sent.state === "moved" ? ends.moved(textRef("card.github_moved")) : ends.fail("github_push_failed", `${ERROR_CODES.github_push_failed.ko} (${sent.line})${NO_WORKFLOW.test(sent.line) ? WORKFLOW_HELP : ""}`);
}

export function pushCardHandler(link: GitHubLink): ServerCardHandler<"push"> {
  const finish = (card: ServerCard<"push">, ends: ReturnType<typeof cardEnds<"push">>): ServerCardOutcome<"push"> => {
    const { repo, branch, sha, memberId } = card.target, url = `https://github.com/${repo}/commit/${sha}`;
    link.watch.track({ project_id: card.projectId, kind: "push", repo, sha, branch, url, member_id: memberId ?? null });
    ends.done(url);
    return { state: "done", result: { sha } };
  };
  return {
    kind: "push",
    async run(card) {
      const ends = cardEnds(link, card, card.target.branch);
      return await uploadCard(link, card, card.target.branch, ends) ?? finish(card, ends);
    },
    async recover(card) {
      const ends = cardEnds(link, card, card.target.branch);
      return await link.ref(card.target.repo, card.target.branch) === card.target.sha ? finish(card, ends) : ends.again(textRef("card.github_restarted"));
    },
  };
}
