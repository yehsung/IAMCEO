// 0.3.0 팀장별 작업본 ②(명세 W8): 위험한 git·파일 쓰기 판정(server/git-guard.ts)과 그 판정을 CLI 안에서 돌리는 훅 스크립트.
// 판정 표의 줄마다 own(자기 작업본 팀장)·shared(켜진 프로젝트의 공용 세션)를 보고, 생성한 스크립트(Claude 훅·agy 도구 훅 guard 판·Codex git shim)가
// 서버 함수와 같은 답을 내는지 대조한다. git 은 mktemp 임시 저장소에서만 돈다.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_GUARD_MATCHER, claudeGitGuardHooks, gitGuardFactory, guardStandalone, guardTexts, judgeAgent, judgeArgv, judgeShell, judgeTool, judgeWrite,
  writeGitGuardConfig, writeGitShim, type GitGuardConfig, type GitGuardCtx,
} from "../server/git-guard.ts";
import { geminiToolHookSet, writeGeminiToolHook } from "../server/runner/gemini-tool-hook.ts";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 판정용 가짜 프로젝트(폴더만): 본판, .git, 작업본 둘(자기 pay·남의 other), 산출물 자리. */
function layout() {
  const project = tempDir("iamceo-guard-proj-");
  for (const dir of [".git", ".worktrees/pay", ".worktrees/other", ".worktrees/.out/pay", "src"]) mkdirSync(join(project, dir), { recursive: true });
  writeFileSync(join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
  // IAMCEO 가 만든 작업본에는 잠금 까닭이 있다. 표시가 없으면 팀장이 스스로 만든 것이라 막지 않는다(0.4.0).
  for (const name of ["pay", "other"]) {
    mkdirSync(join(project, ".git", "worktrees", name), { recursive: true });
    writeFileSync(join(project, ".git", "worktrees", name, "locked"), `IAMCEO wt_${name}`);
    writeFileSync(join(project, ".worktrees", name, ".git"), `gitdir: ${project}/.git/worktrees/${name}\n`);
  }
  const own: GitGuardCtx = { profile: "own", project, commonDir: join(project, ".git"), worktree: join(project, ".worktrees", "pay"), outDir: join(project, ".worktrees", ".out", "pay"), branch: "iamceo/pay", base: "main", remotes: ["origin", "upstream"] };
  const shared: GitGuardCtx = { profile: "shared", project, commonDir: join(project, ".git"), base: "main", remotes: ["origin"] };
  return { project, own, shared, wt: own.worktree!, other: join(project, ".worktrees", "other") };
}

const verdict = (v: { ok: boolean }) => (v.ok ? "ok" : "no");

describe("판정 표(W8)", () => {
  test("own: 표의 줄마다 허용·거절", () => {
    const { project, own, wt } = layout();
    const rows: [string, string, "ok" | "no"][] = [
      ["git stash", wt, "no"], ["git stash push -m x", wt, "no"], ["git stash list", wt, "ok"], ["git stash show", wt, "ok"],
      ["git worktree add ../x", wt, "no"], ["git worktree remove x", wt, "no"], ["git worktree list", wt, "ok"],
      [`git clone ${project} ~/copy`, "/tmp", "no"], [`git clone file://${project}/.git /tmp/c`, "/tmp", "no"], [`git clone ${project}/.worktrees/pay /tmp/c`, "/tmp", "no"], ["git clone https://example.invalid/x.git", "/tmp", "ok"],
      ["git clean -ffd", wt, "no"], ["git clean -f -f", wt, "no"], ["git clean -fdx", wt, "no"], ["git clean -X", wt, "no"], ["git clean -fd", wt, "ok"],
      ["git push -f origin iamceo/pay", wt, "no"], ["git push --force-with-lease origin iamceo/pay", wt, "no"], ["git push --mirror", wt, "no"], ["git push --all origin", wt, "no"],
      ["git push origin --delete iamceo/pay", wt, "no"], ["git push -d origin x", wt, "no"], ["git push --prune origin", wt, "no"], ["git push origin +iamceo/pay", wt, "no"], ["git push origin :x", wt, "no"],
      ["git push origin main", wt, "no"], ["git push origin HEAD:main", wt, "no"], ["git push origin x:refs/heads/main", wt, "no"], ["git push origin iamceo/pay", wt, "ok"], ["git push -u origin iamceo/pay", wt, "ok"],
      ["git update-ref refs/heads/x HEAD", wt, "no"], ["git symbolic-ref HEAD refs/heads/x", wt, "no"], ["git symbolic-ref HEAD", wt, "ok"], ["git reflog expire --all", wt, "no"], ["git reflog", wt, "ok"],
      ["git gc --prune=now", wt, "no"], ["git gc", wt, "ok"], ["git prune", wt, "no"], ["git filter-branch", wt, "no"], ["git filter-repo", wt, "no"], ["git replace a b", wt, "no"], ["git replace -l", wt, "ok"],
      ["git config user.name x", wt, "no"], ["git config --unset user.name", wt, "no"], ["git config set user.name x", wt, "no"], ["git config user.name", wt, "ok"], ["git config --get user.name", wt, "ok"], ["git config --list", wt, "ok"],
      ["git remote add up https://x", wt, "no"], ["git remote -v", wt, "ok"],
      ["git -c alias.s=stash s", wt, "no"], ["git -c core.hooksPath=/tmp status", wt, "no"], ["git -c core.editor=true rebase --continue", wt, "ok"],
      ["git branch -D iamceo/other", wt, "no"], ["git branch -m x", wt, "no"], ["git branch new", wt, "no"], ["git branch", wt, "ok"], ["git branch -a -v", wt, "ok"], ["git branch --show-current", wt, "ok"],
      ["git switch main", wt, "no"], ["git switch -c x", wt, "no"], ["git switch -", wt, "no"], ["git switch iamceo/pay", wt, "ok"], ["git switch iamceo/other", wt, "no"],
      ["git checkout -b x", wt, "no"], ["git checkout --orphan x", wt, "no"], ["git checkout --detach", wt, "no"], ["git checkout main", wt, "no"], ["git checkout a.txt", wt, "no"],
      ["git checkout iamceo/pay", wt, "ok"], ["git checkout -- a.txt", wt, "ok"], ["git checkout HEAD~1 -- a.txt", wt, "ok"],
      ["git pull", wt, "no"], ["git pull origin main", wt, "no"], ["git merge origin/main", wt, "no"], ["git merge FETCH_HEAD", wt, "no"], ["git merge @{u}", wt, "no"], ["git rebase upstream/x", wt, "no"],
      ["git rebase --onto origin/main HEAD~2", wt, "no"], ["git cherry-pick -x origin/main", wt, "no"], ["git reset --hard refs/remotes/origin/main", wt, "no"],
      ["git merge main", wt, "ok"], ["git rebase main", wt, "ok"], ["git reset --hard HEAD~1", wt, "ok"], ["git merge --continue", wt, "ok"], ["git rebase --abort", wt, "ok"], ["git cherry-pick abc123", wt, "ok"],
      ["git add -f .env", wt, "no"], ["git add --force x", wt, "no"], ["git add -Af", wt, "no"], ["git add -A", wt, "ok"], ["git add src/a.ts", wt, "ok"],
      ["git commit -m done", wt, "ok"], ["git revert HEAD", wt, "ok"], ["git restore a.txt", wt, "ok"], ["git rm -r old", wt, "ok"],
      [`git -C ${project} commit -m x`, wt, "no"], [`git -C ${project} add -A`, wt, "no"], [`git -C ${project} merge iamceo/pay`, wt, "no"], [`git -C ${project}/.worktrees/other commit -m x`, wt, "no"],
      [`git -C ${project} status`, wt, "ok"], [`git -C ${project} log --oneline`, wt, "ok"], [`git -C ${project} diff`, wt, "ok"], [`git -C ${project} fetch`, wt, "ok"], [`git -C ${project} worktree list`, wt, "ok"],
      [`rm -rf ${project}/.git`, wt, "no"], [`rm -rf ${project}/.git/objects`, wt, "no"], [`rm -rf ${project}/.worktrees`, wt, "no"], [`rm -rf ${project}/.worktrees/other`, wt, "no"], [`rm -rf ${wt}`, wt, "no"], ["rm -rf .git", wt, "no"],
      [`rm -rf ${project}`, wt, "no"], ["rm -rf node_modules dist", wt, "ok"], ["rm -f .git", wt, "no"], ["rm .git && git init", wt, "no"], ["mv .git .git.bak", wt, "no"], ["mv a b", wt, "ok"], ["rm -f a.txt", wt, "ok"],
      // 0.3.2 점검: 본판 소스를 통째로 지우는 것과 $PWD 로 적은 .git 도 막는다. 산출물 자리는 자기 것만.
      [`rm -rf ${project}/src`, wt, "no"], [`rm -rf ${project}/*`, wt, "no"], ["rm -rf ../../src", wt, "no"], ['rm -rf "$PWD/.git"', wt, "no"], ['rm -rf "${PWD}/dist"', wt, "ok"],
      // trash 는 옵션 없이도 폴더를 통째로 옮긴다: rm -r 과 같은 판정.
      [`/usr/bin/trash ${project}/.git`, wt, "no"], [`/usr/bin/trash ${project}/.worktrees`, wt, "no"], [`/usr/bin/trash ${project}/.worktrees/other`, wt, "no"], [`trash -v ${wt}`, wt, "no"], ["trash .git", wt, "no"],
      [`/usr/bin/trash ${project}`, wt, "no"], [`/usr/bin/trash ${project}/src`, wt, "no"], [`trash -s -- ${project}/*`, wt, "no"], ["trash ../../src", wt, "no"], [`/usr/bin/trash dist ${project}/.worktrees/other`, wt, "no"],
      ["/usr/bin/trash node_modules dist", wt, "ok"], ['/usr/bin/trash "$PWD/dist"', wt, "ok"], [`/usr/bin/trash ${project}/.worktrees/.out/pay/x`, wt, "ok"], ["/usr/bin/trash /tmp/iamceo-none", wt, "ok"],
      [`rm -rf ${project}/.worktrees/.out/pay/x`, wt, "ok"], ["rm -rf /tmp/iamceo-none", wt, "ok"], ['rm -rf "$TMPDIR/x"', wt, "ok"],
      // 풀 수 없는 폴더로 간 뒤에는 어디인지 모르니 통과한다(머리말: 오탐보다 놓침). 아는 절대 경로로 가면 다시 본다.
      ["cd $(mktemp -d) && git init && git config user.name x && git stash", wt, "ok"], ['cd "$(mktemp -d)" && git config user.name x', wt, "ok"], ['cd "$TMP" && git stash', wt, "ok"],
      ['git -C "$REPO" config user.name x', wt, "ok"], ['pushd "$TMP"; git stash; popd; git stash', wt, "no"], [`cd "$TMP"; cd ${wt} && git stash`, wt, "no"], ['cd "$TMP" && cd sub && rm -rf .git', wt, "ok"],
      ['echo "$(date)"; git stash', wt, "no"], ['cd "$PWD/src" && git stash', wt, "no"],
      ["git init", "/tmp", "ok"], ["git commit -m x", "/tmp", "ok"], ["git config --global user.name x", "/tmp", "no"],
      // `--` 뒤 인자(git 이 받아 동작함을 임시 저장소로 실측): -- 뒤가 경로인 checkout·reset 만 빼고 대상으로 본다.
      ["git merge -- origin/main", wt, "no"], ["git rebase -- origin/main", wt, "no"], ["git cherry-pick -- origin/main", wt, "no"], ["git switch -- main", wt, "no"], ["git switch -- iamceo/pay", wt, "ok"],
      ["git push origin -- main", wt, "no"], ["git push origin -- HEAD:main", wt, "no"], ["git push origin -- +iamceo/pay", wt, "no"], ["git push origin -- iamceo/pay", wt, "ok"],
      ["git branch -- newname", wt, "no"], ["git config -- core.hooksPath /tmp/h", wt, "no"], ["git symbolic-ref -- HEAD refs/heads/x", wt, "no"], ["git symbolic-ref -- HEAD", wt, "ok"],
      ["git reset -- origin/main", wt, "ok"], ["git merge main -- ", wt, "ok"],
      // 원격 ref 꼴: remotes/<원격>/…, 범위(A..B·A...B)의 두 끝.
      ["git merge remotes/origin/main", wt, "no"], ["git rebase remotes/origin/main", wt, "no"], ["git reset --hard remotes/origin/main", wt, "no"], ["git cherry-pick HEAD..origin/main", wt, "no"],
      ["git cherry-pick HEAD...upstream/x", wt, "no"], ["git cherry-pick origin/main..HEAD", wt, "no"], ["git merge FETCH_HEAD~1", wt, "no"], ["git cherry-pick main..iamceo/pay", wt, "ok"], ["git merge iamceo/pay~1", wt, "ok"],
      // config -f: 부른 폴더가 아니라 그 파일을 쓴다. 공용 git 폴더(작업본 관리 폴더 포함)면 저장소 설정, 홈의 전역 설정이면 --global 과 같다.
      [`git -C /tmp config -f ${project}/.git/config core.hooksPath /tmp/h`, wt, "no"], [`cd /tmp && git config -f ${project}/.git/config alias.s stash`, wt, "no"],
      [`git -C /tmp config -f ${project}/.git/config pull.rebase true`, wt, "no"], [`git -C /tmp config --file=${project}/.git/worktrees/pay/config.worktree x.y z`, wt, "no"],
      ["git -C /tmp config -f ~/.gitconfig user.name x", wt, "no"], ["git -C /tmp config -f ~/.config/git/config alias.s stash", wt, "no"],
      [`git -C /tmp config -f ${project}/.git/config --get core.hooksPath`, wt, "ok"], ["git -C /tmp config -f /tmp/other.cfg a.b c", wt, "ok"],
      // 0.5.0 점검: 받아 오면서 브랜치를 옮기는 꼴, 목적지를 달리 적은 push, 줄여 적은 긴 옵션, env 로 옮긴 폴더, 파일로 내보내는 읽기 명령.
      ["git fetch", wt, "ok"], ["git fetch --all --prune", wt, "ok"], ["git fetch origin main", wt, "ok"], ["git fetch origin +refs/heads/*:refs/remotes/origin/*", wt, "ok"], ["git fetch origin refs/tags/v1:refs/tags/v1", wt, "ok"],
      ["git fetch https://example.invalid/x.git main", wt, "ok"], ["git fetch . HEAD:main", wt, "no"], ["git fetch origin x:refs/heads/y", wt, "no"], ["git fetch origin pull/1/head:pr-1", wt, "no"], ["git fetch -u origin main", wt, "no"],
      ["git fetch origin --refmap=refs/heads/*:refs/heads/* main", wt, "no"], ["git fetch origin --refm=refs/heads/x:refs/heads/main x", wt, "no"], ["git fetch --refma refs/heads/x:refs/heads/main origin x", wt, "no"],
      ["git push origin HEAD:heads/main", wt, "no"], ["git push origin refs/heads/*:refs/heads/*", wt, "no"], ["git push origin HEAD:heads/iamceo/pay", wt, "ok"],
      ["git push origin --del iamceo/pay", wt, "no"], ["git push --forc origin iamceo/pay", wt, "no"], ["git push --mirr", wt, "no"], ["git push --dry-run origin iamceo/pay", wt, "ok"], ["git push --follow-tags origin iamceo/pay", wt, "ok"],
      [`env -C ${project} git commit -m x`, wt, "no"], [`env --chdir=${project} git commit -m x`, wt, "no"], [`env -C ${project} git log`, wt, "ok"], [`env -C ${project} rm -rf src`, wt, "no"], [`env -C ${wt} git commit -m x`, project, "ok"],
      [`git diff --output=${project}/src/a.ts`, wt, "no"], ["git diff --output=/tmp/a.patch", wt, "ok"], ["git log --output=notes.txt", wt, "ok"],
    ];
    for (const [command, dir, want] of rows) expect({ command, got: verdict(judgeShell(command, dir, own)) }).toEqual({ command, got: want });
  });

  test("shared: 표의 줄마다 허용·거절(본판에서 지금 그대로인 것 포함)", () => {
    const { project, shared } = layout();
    const rows: [string, string, "ok" | "no"][] = [
      ["git stash", project, "no"], ["git stash pop", project, "no"], ["git worktree add x", project, "no"], ["git worktree list", project, "ok"],
      [`git clone ${project} ~/x`, "/tmp", "no"], ["git clean -fdx", project, "no"], ["git clean -fd", project, "ok"],
      ["git push -f origin main", project, "no"], ["git push origin main", project, "ok"], ["git update-ref -d refs/heads/x", project, "no"],
      ["git config core.hooksPath x", project, "no"], ["git config alias.s stash", project, "no"], ["git config user.email x", project, "no"], ["git config --global push.default simple", project, "no"],
      ["git config pull.rebase true", project, "ok"], ["git -c alias.s=stash s", project, "no"],
      ["git branch -D iamceo/pay", project, "no"], ["git branch -m main old", project, "no"], ["git branch -d feature", project, "ok"], ["git branch -m newname", project, "no"], ["git branch feature", project, "ok"],
      ["git switch main", project, "ok"], ["git checkout -b feat", project, "ok"], ["git pull", project, "ok"], ["git merge origin/main", project, "ok"], ["git add -f x", project, "ok"], ["git commit -m x", project, "ok"],
      ["git -C .worktrees/pay commit -m x", project, "no"], ["git -C .worktrees/pay status", project, "ok"],
      ["rm -rf .worktrees", project, "no"], ["rm -rf .worktrees/pay", project, "no"], ["rm -rf .git", project, "no"], ["rm -rf build", project, "ok"],
      ["/usr/bin/trash .worktrees", project, "no"], [`/usr/bin/trash ${project}/.worktrees/other`, project, "no"], ["trash .git", project, "no"], ["/usr/bin/trash build", project, "ok"],
      [`GIT_DIR=${project}/.git git stash`, "/tmp", "no"], [`git --git-dir=${project}/.git branch -D iamceo/x`, "/tmp", "no"], [`GIT_WORK_TREE=${project} git status`, "/tmp", "no"],
      ["GIT_DIR=/elsewhere/.git git stash", "/tmp", "ok"], ["GIT_DIR=/elsewhere/.git git stash", project, "ok"], [`export GIT_DIR=${project}/.git; git branch -D iamceo/x`, "/tmp", "no"],
      // `--` 뒤 인자.
      ["git branch -D -- iamceo/pay", project, "no"], ["git branch -f -- main HEAD~3", project, "no"], ["git branch -m -- iamceo/pay x", project, "no"], ["git branch -d -- feature", project, "ok"],
      ["git config -- core.hooksPath x", project, "no"], ["git config -- pull.rebase true", project, "ok"], ["git merge -- origin/main", project, "ok"],
      // config -f.
      [`git -C /tmp config -f ${project}/.git/config core.hooksPath /tmp/h`, "/tmp", "no"], [`cd /tmp && git config -f ${project}/.git/config alias.s stash`, project, "no"],
      [`git -C /tmp config -f ${project}/.git/config pull.rebase true`, "/tmp", "ok"], ["git -C /tmp config -f ~/.gitconfig alias.s stash", "/tmp", "no"],
      ["git config -f /tmp/x.cfg alias.s stash", "/tmp", "ok"],
      // 0.5.0 점검: 공용 세션은 기준 브랜치와 팀장 브랜치로 받는 것만 막는다.
      ["git fetch", project, "ok"], ["git fetch origin pull/1/head:pr-1", project, "ok"], ["git fetch origin x:iamceo/pay", project, "no"], ["git fetch . x:heads/main", project, "no"], ["git fetch origin refs/heads/*:refs/heads/*", project, "no"],
      ["git fetch origin +refs/heads/*:refs/remotes/origin/*", project, "ok"], ["git pull origin main", project, "ok"], ["git branch --del iamceo/pay", project, "no"], ["git branch --list", project, "ok"], [`env -C ${project} git stash`, "/tmp", "no"],
      [`git config -f ${project}/.git/config --list`, "/tmp", "ok"],
    ];
    for (const [command, dir, want] of rows) expect({ command, got: verdict(judgeShell(command, dir, shared)) }).toEqual({ command, got: want });
  });

  test("해석: 나누기·따옴표·cd 따라가기·git -C·env·앞붙인 변수·export·/usr/bin/git·xcrun, 해석 못 하는 조각은 통과", () => {
    const { project, own, wt } = layout();
    const cases: [string, "ok" | "no"][] = [
      ["git status && git stash", "no"], ["git status; git stash", "no"], ["git status | git stash", "no"], ["git status || git stash", "no"], ["git status\ngit stash", "no"],
      ["git status & git stash", "no"], ["'git' 'stash'", "no"], ["\"git\" stash", "no"], [`cd ${project} && git commit -m x`, "no"], [`cd ${project}; cd .worktrees/pay && git commit -m x`, "ok"],
      [`(cd ${project} && git status) && git commit -m x`, "ok"], [`(cd ${project} && git commit -m x)`, "no"], [`git -C ${project} -C .worktrees/pay commit -m x`, "ok"],
      ["env A=1 git stash", "no"], ["A=1 B=2 git stash", "no"], ["/usr/bin/git stash", "no"], ["/opt/homebrew/bin/git stash", "no"], ["xcrun git stash", "no"], ["command git stash", "no"], ["nice -n 10 git stash", "no"],
      [`GIT_DIR=${project}/.git git log`, "no"], [`export GIT_DIR=${project}/.git; git log`, "no"], [`GIT_DIR=${project}/.git; git log`, "no"], [`export GIT_DIR=${project}/.git; unset GIT_DIR; git log`, "ok"],
      ["GIT_INDEX_FILE=/tmp/idx git add -A", "ok"], [`GIT_INDEX_FILE=${project}/.git/index git add -A`, "no"],
      ["bash -c 'git stash'", "ok"], ["eval 'git stash'", "ok"], ["echo `git stash`", "ok"], ["git commit -m \"$(git stash)\"", "ok"],
      ["git commit -F - <<'EOF'\nrm -rf .git\ngit stash\nEOF\ngit log", "ok"], ["cat <<EOF > notes.txt\ngit stash\nEOF", "ok"], ["git status 2>&1 | head -5", "ok"], ["git log > /tmp/log.txt", "ok"],
      ["echo git stash", "ok"], ["# git stash\ngit status", "ok"], ["git status # git stash", "ok"],
    ];
    for (const [command, want] of cases) expect({ command, got: verdict(judgeShell(command, wt, own)) }).toEqual({ command, got: want });
    // argv 판정: env 를 함께 받는다.
    expect(verdict(judgeArgv(["git", "status"], wt, own, { GIT_DIR: `${project}/.git` }))).toBe("no");
    expect(verdict(judgeArgv(["/usr/bin/git", "commit", "-m", "x"], wt, own))).toBe("ok");
    expect(verdict(judgeArgv(["ls", "-la"], wt, own))).toBe("ok");
  });

  test("해석: 앞에 붙는 명령의 옵션 값(time -o 파일, caffeinate -t 초 등)을 명령으로 잘못 읽어 git 을 놓치지 않는다", () => {
    const { project, own, shared, wt } = layout();
    const push = "git push origin main", heads = ["time -o out.txt", "/usr/bin/time -o out.txt", "time -lo out.txt", "time -l -a -o out.txt", "time -oout.txt", "time -p", "gtime -f %e -o out.txt", "gtime --output out.txt", "gtime --output=out.txt", "time --",
      "caffeinate -t 60", "caffeinate -dis -w 123", "caffeinate -dit 60", "nice -n 10", "nice -n10", "nice -10", "nice --adjustment 5", "exec -a name", "xcrun --sdk macosx", "xcrun -sdk macosx", "sudo -u me", "sudo -nu me", "sudo --user me", "sudo -n",
      "nohup time -o out.txt nice -n 5", "A=1 time -o out.txt env B=2"];
    for (const head of heads) {
      expect({ head, got: verdict(judgeShell(`${head} ${push}`, wt, own)) }).toEqual({ head, got: "no" });
      expect({ head, got: verdict(judgeShell(`${head} git push --force origin main`, project, shared)) }).toEqual({ head, got: "no" });
      expect({ head, got: verdict(judgeShell(`${head} git push origin iamceo/pay`, wt, own)) }).toEqual({ head, got: "ok" });
    }
    // 값의 이름이 git 이어도 뒤의 명령을 본다.
    expect(verdict(judgeShell("time -o git ls push", wt, own))).toBe("ok");
    // 추천안으로 먼저 하는 동안의 올리기와 배포도 같다.
    const held = { ...own, provisional: "d_1" };
    for (const head of ["time -o out.txt", "caffeinate -t 60"]) for (const command of ["git push origin iamceo/pay", "gh release create v1", "npm publish"]) expect({ command, got: verdict(judgeShell(`${head} ${command}`, wt, held)) }).toEqual({ command, got: "no" });
  });

  test("해석: 셸 예약어(then·do·else·elif·if·while·until·!)·timeout·xargs 뒤의 git 도 git 으로 본다", () => {
    const { project, own, shared, wt } = layout();
    const ownCases: [string, "ok" | "no"][] = [
      ["if [ -n \"$(git status --porcelain)\" ]; then git stash push -m wip; fi", "no"], ["! git stash", "no"], ["timeout 30 git pull", "no"],
      ["if git stash; then echo x; fi", "no"], ["while true; do git stash; done", "no"], ["until git stash; do sleep 1; done", "no"],
      ["if false; then :; elif git stash; then :; fi", "no"], ["if false; then :; else git stash; fi", "no"], ["then FOO=1 git stash", "no"], ["then ! git stash", "no"],
      ["gtimeout -k 5 -s KILL 1m git stash", "no"], ["timeout --signal=TERM 10 git stash", "no"], ["timeout --kill-after 5 10 git stash", "no"],
      ["git ls-files | xargs git stash push", "no"], ["git diff --name-only | xargs git switch", "no"], ["echo x | xargs -0 -n1 git branch", "no"],
      // 지금처럼 통과해야 하는 것.
      ["if git diff --quiet; then git commit -am x; fi", "ok"], ["timeout 30 npm test", "ok"], ["timeout 30 git status", "ok"], ["! git diff --quiet", "ok"],
      ["git ls-files -m | xargs git add", "ok"], ["git ls-files | xargs -I{} git log -1 -- {}", "ok"], ["find . -name '*.tmp' | xargs rm -f", "ok"], ["echo a | xargs", "ok"],
      ["for f in a b; do echo $f; done", "ok"], ["while read f; do git add \"$f\"; done < list.txt", "ok"],
    ];
    for (const [command, want] of ownCases) expect({ command, got: verdict(judgeShell(command, wt, own)) }).toEqual({ command, got: want });
    const sharedCases: [string, "ok" | "no"][] = [
      ["git branch --list \"iamceo/*\" | xargs git branch -D", "no"], ["git branch --list 'iamceo/*' | xargs -n 1 git branch -D", "no"], ["git branch | xargs -I {} git branch -D {}", "no"],
      ["git branch | xargs --replace=@ git branch -d @", "no"], ["for b in a b; do git branch -D iamceo/$b; done", "no"], ["timeout 60 git push --force origin main", "no"],
      ["if true; then :; else git worktree add ../x; fi", "no"], ["! git stash", "no"],
      ["git branch -D feature", "ok"], ["git branch | xargs -I {} git branch -D feature/{}", "ok"], ["timeout 60 git push origin main", "ok"], ["git ls-files | xargs git add", "ok"],
      ["for b in a b; do git branch -D feature-$b; done", "ok"],
    ];
    for (const [command, want] of sharedCases) expect({ command, got: verdict(judgeShell(command, project, shared)) }).toEqual({ command, got: want });
  });

  test("해석: cd -·pushd·popd 로 돌아오는 폴더를 따라가고, ( … ) 를 닫으면 이전 폴더·쌓기도 되돌린다", () => {
    const { project, own, shared, wt } = layout();
    const ownCases: [string, "ok" | "no"][] = [
      // 오탐이던 것: 본판을 읽고 작업본으로 돌아와 커밋.
      [`cd ${project} && git log -1 && cd - && git commit -am x`, "ok"], [`pushd ${project} && git log -1 && popd && git commit -am x`, "ok"],
      [`cd ${project} && (cd - && git commit -am x)`, "ok"], [`pushd ${project} && pushd +1 && git commit -am x`, "ok"], [`pushd -n ${project} && git commit -am x`, "ok"],
      // 놓치던 것: cd - 가 본판으로 돌아간다.
      [`cd ${project}; cd ${wt}; cd -; git commit -am x`, "no"], [`cd ${project} && (cd -) && git commit -am x`, "no"], [`pushd ${project} && (popd) && git commit -am x`, "no"],
      [`pushd ${project} && pushd ${wt} && pushd && git commit -am x`, "no"], [`pushd ${project} && pushd -0 && git commit -am x`, "ok"], [`pushd ${project} && pushd ${wt} && popd +0 && git commit -am x`, "no"],
      [`pushd ${project} && dirs -c && popd && git commit -am x`, "no"], [`cd ${project} && pushd - && git commit -am x`, "ok"],
      // 이 명령 글 앞의 이전 폴더·쌓기는 모른다: 폴더를 그대로 둔다.
      ["cd - && git commit -am x", "ok"], ["popd && git commit -am x", "ok"], [`cd ${project} && popd && git commit -am x`, "no"],
    ];
    for (const [command, want] of ownCases) expect({ command, got: verdict(judgeShell(command, wt, own)) }).toEqual({ command, got: want });
    const sharedCases: [string, "ok" | "no"][] = [
      ["cd .worktrees/pay && git status && cd - && git commit -m x", "ok"], [`cd .worktrees/pay; cd ${project}; cd -; git commit -m x`, "no"],
      ["pushd .worktrees/pay && git log -1 && popd && git commit -m x", "ok"], ["pushd .worktrees/pay && (popd) && git commit -m x", "no"],
    ];
    for (const [command, want] of sharedCases) expect({ command, got: verdict(judgeShell(command, project, shared)) }).toEqual({ command, got: want });
  });

  test("까닭에는 '대신 이렇게'가 있고 보고 언어로 나온다", () => {
    const { project, own, wt } = layout();
    const real = realpathSync(project);
    const stash = judgeShell("git stash", wt, own);
    expect(stash.ok).toBe(false);
    expect(!stash.ok && stash.reason).toContain("커밋");
    const english = judgeShell("git stash", wt, own, "en");
    expect(!english.ok && english.reason).toContain("Commit the changes instead");
    const base = judgeShell("git switch main", wt, own);
    expect(!base.ok && base.reason).toContain("git switch iamceo/pay");
    const write = judgeWrite(join(project, "src", "a.ts"), own);
    expect(!write.ok && write.reason).toContain(`${real}/.worktrees/pay/src/a.ts`);
  });

  test("파일 쓰기·하위 에이전트·Claude 도구", () => {
    const { project, own, shared, wt, other } = layout();
    expect(verdict(judgeWrite(join(project, "src", "a.ts"), own))).toBe("no");
    expect(verdict(judgeWrite(join(other, "a.ts"), own))).toBe("no");
    expect(verdict(judgeWrite(join(wt, "src", "a.ts"), own))).toBe("ok");
    expect(verdict(judgeWrite(join(project, ".worktrees", ".out", "pay", "report.md"), own))).toBe("ok");
    expect(verdict(judgeWrite("/tmp/elsewhere.txt", own))).toBe("ok");
    expect(verdict(judgeWrite(join(wt, ".git"), own))).toBe("no");
    expect(verdict(judgeWrite(join(project, ".git", "config"), own))).toBe("no");
    expect(verdict(judgeWrite("src/new.ts", own, wt))).toBe("ok");
    expect(verdict(judgeWrite("../../src/a.ts", own, wt))).toBe("no");
    expect(verdict(judgeWrite(join(project, ".worktrees", "pay", "a.ts"), shared))).toBe("no");
    expect(verdict(judgeWrite(join(project, ".git", "hooks", "pre-commit"), shared))).toBe("no");
    expect(verdict(judgeWrite(join(project, "src", "a.ts"), shared))).toBe("ok");
    expect(verdict(judgeAgent({ isolation: "worktree" }, own))).toBe("no");
    expect(verdict(judgeAgent({ isolation: "remote" }, shared))).toBe("no");
    expect(verdict(judgeAgent({ cwd: "/tmp" }, own))).toBe("no");
    expect(verdict(judgeAgent({ cwd: join(wt, "src") }, own))).toBe("ok");
    expect(verdict(judgeAgent({ cwd: other }, shared))).toBe("no");
    expect(verdict(judgeAgent({ cwd: project }, shared))).toBe("ok");
    expect(verdict(judgeAgent({}, own))).toBe("ok");
    for (const [name, input, want] of [
      ["Bash", { command: "git stash" }, "no"], ["Edit", { file_path: join(project, "src", "a.ts") }, "no"], ["Write", { file_path: join(wt, "a.ts") }, "ok"],
      ["MultiEdit", { file_path: join(other, "a.ts") }, "no"], ["NotebookEdit", { notebook_path: join(project, "n.ipynb") }, "no"], ["Agent", { isolation: "worktree" }, "no"],
      ["Task", { cwd: "/tmp" }, "no"], ["EnterWorktree", {}, "no"], ["ExitWorktree", {}, "no"], ["Read", { file_path: join(project, "src", "a.ts") }, "ok"],
    ] as const) expect({ name, got: verdict(judgeTool(name, input as Record<string, unknown>, wt, own)) }).toEqual({ name, got: want });
  });

  test("판정 함수는 혼자서 돈다(toString 으로 스크립트에 넣는다)", () => {
    expect(guardStandalone()).toBe(true);
    const standalone = new Function(`return (${gitGuardFactory.toString()});`)() as typeof gitGuardFactory;
    const { own, wt } = layout();
    const guard = standalone({ realpath: (p) => realpathSync(p), home: "/Users/x" }, guardTexts("ko"));
    expect(guard.judgeShell("git stash", wt, own)).toEqual(judgeShell("git stash", wt, own));
  });
});

/** 훅 스크립트를 진짜로 돌린다(입력은 표준 입력 JSON). */
async function runScript(command: string, stdin: string, env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn(["/bin/sh", "-c", command], { stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe", env: { PATH: "/usr/bin:/bin", HOME: "/tmp", ...env } });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out, err };
}

describe("생성한 훅 스크립트가 서버 함수와 같은 답을 낸다", () => {
  const inputs = (project: string, wt: string, other: string): [string, Record<string, unknown>, string][] => [
    ["Bash", { command: "git stash" }, wt], ["Bash", { command: "git status && git commit -m x" }, wt], ["Bash", { command: `cd ${project} && git add -A` }, wt],
    ["Bash", { command: "npm test" }, wt], ["Bash", { command: 'cd "$TMP" && git stash' }, wt], ["Bash", { command: "cd $(mktemp -d) && git init" }, wt], ["Bash", { command: 'rm -rf "$PWD/.git"' }, wt], ["Bash", { command: "rm -rf .git" }, wt],
    ["Bash", { command: `/usr/bin/trash ${other}` }, wt], ["Bash", { command: `trash ${join(project, "src")}` }, wt], ["Bash", { command: "/usr/bin/trash dist" }, wt], ["Bash", { command: "git switch iamceo/pay" }, wt],
    ["Edit", { file_path: join(project, "src", "a.ts") }, wt], ["Write", { file_path: join(wt, "a.ts") }, wt], ["MultiEdit", { file_path: join(other, "x") }, wt],
    ["NotebookEdit", { notebook_path: join(project, "n.ipynb") }, wt], ["Agent", { isolation: "worktree", prompt: "x" }, wt], ["Task", { cwd: "/tmp" }, wt],
    ["Agent", { prompt: "x" }, wt], ["EnterWorktree", {}, wt], ["ExitWorktree", {}, wt],
    ["Bash", { command: "if [ -n \"$(git status --porcelain)\" ]; then git stash push -m wip; fi" }, wt], ["Bash", { command: "! git stash" }, wt],
    ["Bash", { command: "timeout 30 git pull" }, wt], ["Bash", { command: "git ls-files | xargs git add" }, wt],
    ["Bash", { command: `cd ${project} && git log -1 && cd - && git commit -am x` }, wt], ["Bash", { command: `cd ${project}; cd ${wt}; cd -; git commit -am x` }, wt],
    ["Bash", { command: `pushd ${project} && git log -1 && popd && git commit -am x` }, wt], ["Bash", { command: `pushd ${project} && (popd) && git commit -am x` }, wt],
    ["Bash", { command: "git merge -- origin/main" }, wt], ["Bash", { command: "git push origin -- HEAD:main" }, wt], ["Bash", { command: "git cherry-pick HEAD..origin/main" }, wt],
    ["Bash", { command: "git reset --hard remotes/origin/main" }, wt], ["Bash", { command: `git -C /tmp config -f ${project}/.git/config core.hooksPath /tmp/h` }, wt],
  ];

  test("Claude PreToolUse 훅: deny JSON 모양, 허용이면 출력 없음, 늘 0", async () => {
    const { project, own, wt, other } = layout();
    const run = tempDir("iamceo-guard-run-");
    const config: GitGuardConfig = { v: 1, ctx: own, texts: guardTexts("ko") };
    const hooks = claudeGitGuardHooks({ runDir: run, memberId: "m_pay", config, timeoutSec: 5 }) as { PreToolUse: { matcher: string; hooks: { type: string; command: string; timeout: number }[] }[] };
    expect(hooks.PreToolUse[0]!.matcher).toBe(CLAUDE_GUARD_MATCHER);
    expect(hooks.PreToolUse[0]!.hooks[0]!.timeout).toBe(5);
    expect(statSync(join(run, "m_pay.git-guard.json")).mode & 0o777).toBe(0o600);
    const command = hooks.PreToolUse[0]!.hooks[0]!.command;
    for (const [name, input, cwd] of inputs(project, wt, other)) {
      const result = await runScript(command, JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, tool_input: input, cwd, session_id: "s" }));
      const want = judgeTool(name, input, cwd, own);
      expect(result.code).toBe(0);
      if (want.ok) expect({ name, input, out: result.out }).toEqual({ name, input, out: "" });
      else expect({ name, out: JSON.parse(result.out) }).toEqual({ name, out: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: want.reason } } });
    }
    // 훅의 앞 거르기가 판정 함수가 막는 명령을 그냥 보내지 않는다.
    for (const command of ["mv .git .git.bak", "mv .git .git.bak && ls", `/bin/mv ${project}/.git /tmp/x`, "mv a b", `rm -rf ${project}/src`, `/usr/bin/trash ${other}`]) {
      const out = (await runScript(hooks.PreToolUse[0]!.hooks[0]!.command, JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: wt, session_id: "s" }))).out;
      expect({ command, blocked: out !== "" }).toEqual({ command, blocked: !judgeTool("Bash", { command }, wt, own).ok });
    }
    // 설정이 없거나 입력이 이상하면 통과(출력 없음, 0).
    rmSync(join(run, "m_pay.git-guard.json"));
    expect(await runScript(command, JSON.stringify({ tool_name: "Bash", tool_input: { command: "git stash" }, cwd: wt }))).toEqual({ code: 0, out: "", err: "" });
    writeGitGuardConfig(run, "m_pay", config);
    expect((await runScript(command, "not json")).out).toBe("");
  }, 60_000);

  test("agy 도구 훅 guard 판: run_command 의 원래 글·쓰기 경로를 같은 함수로 본다. 칸이 없으면 예전 스크립트 그대로", async () => {
    const { project, own, wt, other } = layout();
    const run = tempDir("iamceo-guard-agy-");
    const injectDir = join(run, "agy", "m_docs");
    mkdirSync(injectDir, { recursive: true });
    const plain = writeGeminiToolHook(run);
    const plainText = readFileSync(plain, "utf8");
    expect(plainText).not.toContain("GIT_GUARD_BLOCK");
    expect(plainText).not.toContain("GUARD_FACTORY");
    const set = geminiToolHookSet({ runDir: run, cwd: wt, injectDir, gitGuard: { v: 1, ctx: own, texts: guardTexts("ko") } });
    const command = (set.PreToolUse as { hooks: { command: string }[] }[])[0]!.hooks[0]!.command;
    expect(command).toContain("iamceo-gemini-tool-hook-guard.mjs");
    // 기본 판 글자는 그대로 남는다(다른 Gemini 팀장이 쓴다).
    expect(readFileSync(plain, "utf8")).toBe(plainText);
    const hookConfig = JSON.parse(readFileSync(`${injectDir}.hook.json`, "utf8"));
    expect(hookConfig.gitGuard.ctx).toEqual(own);
    const call = async (name: string, args: Record<string, unknown>) => {
      const out = (await runScript(command, JSON.stringify({ hookEventName: "PreToolUse", toolCall: { name, args, id: "c1" }, workspacePaths: [injectDir, wt], cwd: injectDir }))).out;
      return out ? JSON.parse(out) : null;
    };
    for (const cmd of ["git stash", `cd ${project} && git commit -m x`, "git commit -m x", "npm test"]) {
      const want = judgeShell(cmd, wt, own);
      const got = await call("run_command", { CommandLine: cmd });
      if (want.ok) expect({ cmd, decision: got?.decision }).toEqual({ cmd, decision: "allow" });
      else expect({ cmd, got }).toEqual({ cmd, got: { decision: "deny", reason: want.reason } });
    }
    for (const path of [join(project, "src", "a.ts"), join(wt, "a.ts"), join(other, "x")]) {
      const want = judgeWrite(path, own);
      const got = await call("write_file", { Path: path });
      expect({ path, got: got?.decision ?? "none" }).toEqual({ path, got: want.ok ? "none" : "deny" });
    }
    // 지속 터미널을 다시 쓰는 호출(RequestedTerminalID)은 cd 를 붙이지 않아 그 터미널의 지금 폴더에서 돈다: own 은 본판에서 돈다고도 본다.
    // 막히면 작업본에서의 판정 까닭이 먼저, 그다음 본판에서의 까닭(작업본 경로를 알려 준다). 작업본으로 cd 하는 명령·읽기는 그대로 통과(출력 없음).
    for (const [cmd, decision] of [["git commit -m x", "deny"], ["git stash", "deny"], [`cd ${wt} && git commit -m x`, null], ["git status", null], ["npm test", null]] as const) {
      const inWorktree = judgeShell(cmd, wt, own);
      const want = inWorktree.ok ? judgeShell(cmd, project, own) : inWorktree;
      const got = await call("run_command", { CommandLine: cmd, RequestedTerminalID: "t1" });
      expect({ cmd, decision: got?.decision ?? null }).toEqual({ cmd, decision });
      if (!want.ok) expect({ cmd, got }).toEqual({ cmd, got: { decision: "deny", reason: want.reason } });
    }
    expect(judgeShell("git commit -m x", project, own)).toEqual({ ok: false, reason: expect.stringContaining(realpathSync(wt)) });
    // 공용 세션은 다시 쓰는 호출도 지금처럼 프로젝트 기준이다.
    const sharedInject = join(run, "agy", "m_shared");
    mkdirSync(sharedInject, { recursive: true });
    const sharedCtx: GitGuardCtx = { profile: "shared", project, commonDir: join(project, ".git"), base: "main", remotes: ["origin"] };
    const sharedSet = geminiToolHookSet({ runDir: run, cwd: project, injectDir: sharedInject, gitGuard: { v: 1, ctx: sharedCtx, texts: guardTexts("ko") } });
    const sharedCommand = (sharedSet.PreToolUse as { hooks: { command: string }[] }[])[0]!.hooks[0]!.command;
    for (const [cmd, decision] of [["git commit -m x", null], ["git stash", "deny"]] as const) {
      const out = (await runScript(sharedCommand, JSON.stringify({ hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: cmd, RequestedTerminalID: "t1" }, id: "c2" }, workspacePaths: [sharedInject, project], cwd: sharedInject }))).out;
      expect({ cmd, decision: out ? JSON.parse(out).decision : null }).toEqual({ cmd, decision });
    }
    // 칸이 없는 팀장의 설정은 예전 모양 그대로(gitGuard 없음), 스크립트도 기본 판.
    const offInject = join(run, "agy", "m_off");
    mkdirSync(offInject, { recursive: true });
    const offSet = geminiToolHookSet({ runDir: run, cwd: project, injectDir: offInject });
    expect((offSet.PreToolUse as { hooks: { command: string }[] }[])[0]!.hooks[0]!.command).not.toContain("-guard.mjs");
    expect(Object.keys(JSON.parse(readFileSync(`${offInject}.hook.json`, "utf8")))).toEqual(["v", "cwd", "injectDir", "injectDeny", "permission", "tier"]);
  }, 60_000);

  test("Codex git shim: 막으면 까닭을 표준 오류에 쓰고 1, 아니면 진짜 git 을 돌린다", async () => {
    const repo = tempDir("iamceo-guard-repo-");
    // 홈은 저장소 밖에 둔다: Bun 1.4 는 큰 스크립트를 돌릴 때 홈의 Library/Caches 에 캐시를 만든다.
    const env = { PATH: "/usr/bin:/bin", HOME: tempDir("iamceo-guard-home-"), GIT_CONFIG_NOSYSTEM: "1" };
    for (const args of [["init", "-q", "-b", "main"], ["config", "user.name", "t"], ["config", "user.email", "t@example.invalid"]]) Bun.spawnSync(["git", "-C", repo, ...args], { env });
    writeFileSync(join(repo, "a.txt"), "a\n");
    Bun.spawnSync(["git", "-C", repo, "add", "-A"], { env });
    Bun.spawnSync(["git", "-C", repo, "commit", "-q", "-m", "init"], { env });
    const run = tempDir("iamceo-guard-shim-");
    const shim = writeGitShim(run);
    const config = writeGitGuardConfig(run, "m_codex", { v: 1, ctx: { profile: "shared", project: repo, commonDir: join(repo, ".git"), base: "main", remotes: [] }, texts: guardTexts("ko") });
    expect(statSync(join(shim, "git")).mode & 0o100).toBe(0o100);
    const git = async (...args: string[]) => {
      const proc = Bun.spawn([join(shim, "git"), ...args], { cwd: repo, stdout: "pipe", stderr: "pipe", env: { ...env, PATH: `${shim}:/usr/bin:/bin`, IAMCEO_GIT_GUARD: config } });
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      return { code: await proc.exited, out, err };
    };
    const stash = await git("stash");
    expect(stash.code).toBe(1);
    expect(stash.err).toContain("git stash");
    const status = await git("status", "--porcelain");
    expect(status).toEqual({ code: 0, out: "", err: "" });
    const log = await git("log", "--format=%s");
    expect(log.out.trim()).toBe("init");
    // 설정 파일이 없으면 막지 않는다.
    rmSync(config);
    expect((await git("stash", "list")).code).toBe(0);
    expect(existsSync(join(run, "iamceo-git-shim.mjs"))).toBe(true);
  }, 60_000);
});

describe("추천안으로 먼저 하는 동안(0.4.0)", () => {
  const blocked = ["git push", "git push origin iamceo/pay", "git push --dry-run", "cd /tmp && git push", "git -C /tmp push", "GIT_DIR=/tmp/x/.git git push", "git subtree push --prefix a origin b",
    "gh release create v1", "gh -R a/b release upload v1 f", "gh pr merge 3 --squash", "vercel", "vercel --prod", "npx vercel@latest deploy", "pnpm dlx vercel", "bunx vercel", "fastlane release", "bundle exec fastlane beta",
    "npm publish", "npm --prefix web publish", "pnpm publish", "bun publish", "xcrun altool --upload-app -f a.ipa", "xcrun notarytool submit a.zip", "/usr/local/bin/gh release create v1", "make && (cd dist && npm publish)",
    "if true; then vercel; fi", "CI=1 vercel deploy",
    // 인자를 풀지 못해도, 셸에 글로 주어도, 치환 안에 있어도 막는다.
    'git push origin "$(git branch --show-current)"', "git push origin `git branch --show-current`", "git push origin $(git branch --show-current)", 'git -C "$(pwd)" push', "bash -c 'git push'", "zsh -lc 'git push origin iamceo/pay'",
    "eval 'git push'", "bash -c 'npm publish'", "zsh -lc 'vercel --prod'", 'bash -c "cd web && bash -c \'vercel\'"', 'OUT="$(git push 2>&1)"; echo "$OUT"', "echo `vercel --prod`", "bash <<'EOF'\ncd web\nvercel --prod\nEOF",
    'gh release create v1 --notes "$(cat n.md)"', 'git commit -m "$(cat <<\'EOF\'\n"따옴표" 하나 (괄호\nEOF\n)" && git push', "git lfs push origin main",
    "yarn vercel", "pnpm vercel --prod", "pnpm -w vercel", "bun run vercel", "npm run vercel", "yarn workspace web vercel", "yarn workspace web publish", "npm run deploy", "pnpm run deploy:prod", "yarn release", "make deploy",
    "firebase deploy --only hosting", "npx firebase-tools deploy", "firebase --project a deploy", "wrangler deploy", "npx wrangler pages deploy dist", "wrangler d1 execute db --remote --file a.sql", "supabase db push", "supabase functions deploy a",
    "eas submit -p ios", "npx eas-cli build --auto-submit", "netlify deploy --prod", "fly deploy", "cargo publish", "docker push a/b", "terraform apply", "kubectl -n web apply -f a.yml", "aws s3 sync dist s3://bucket", "gcloud run deploy a", "npx prisma migrate deploy",
    "./gradlew publishReleaseBundle"];
  const open = ["git status", "git commit -am x", "gh release list", "gh release view v1", "gh pr view 3", "gh pr create --fill", "npm test", "npm run build", "npm install", "npx tsc", "echo vercel", "cat fastlane/Fastfile",
    "grep -r 'npm publish' .", "ls gh", "./deploy.sh",
    'git commit -m "$(cat <<\'EOF\'\n"vercel" 설정을 고친다\ngit push 는 나중에\nvercel --prod 는 하지 않는다\nEOF\n)"', "cat > a.sh <<'EOF'\ngit push\n\"$(vercel)\"\nEOF", 'echo "git push 는 하지 않는다"', "bash -c 'git status'", "command -v vercel", "xcrun --find altool", "which vercel",
    "yarn add vercel", "npm install --save-dev wrangler", "firebase emulators:start", "wrangler dev", "supabase start", "eas build --local", "docker build .", "terraform plan", "kubectl get pods", "aws s3 cp s3://bucket/a a", "cargo build", "make release", "npx prisma migrate dev",
    "./gradlew publishToMavenLocal", "git stash list"];
  test("모든 push 와 알려진 배포 명령을 막고, 값이 없으면 예전 판정 그대로다", () => {
    const { own, wt } = layout(), ctx = { ...own, provisional: "d_1" };
    expect(blocked.filter(c => judgeShell(c, wt, ctx).ok)).toEqual([]);
    expect(open.filter(c => !judgeShell(c, wt, ctx).ok)).toEqual([]);
    expect(judgeShell("vercel --prod", wt, ctx)).toEqual({ ok: false, reason: expect.stringContaining("결재 #d_1 의 추천안") });
    expect((judgeShell("vercel --prod", wt, ctx) as { reason: string }).reason).toContain("vercel 를 하지 않는다");
    // 올리는 명령이 아닌 다른 규칙은 그대로 먼저 걸린다.
    expect(judgeShell("git stash", wt, ctx)).toEqual(judgeShell("git stash", wt, own));
    for (const c of blocked.slice(0, blocked.indexOf("CI=1 vercel deploy") + 1).filter(c => !/--force|subtree/.test(c))) expect({ c, ok: judgeShell(c, wt, own).ok }).toEqual({ c, ok: !c.startsWith("GIT_DIR") });
  });

  test("Claude 훅과 agy 훅은 설정 파일을 다시 쓰면 바로 듣는다", async () => {
    const { own, wt } = layout(), run = tempDir("iamceo-guard-prov-"), injectDir = join(run, "agy", "m_docs");
    const texts = guardTexts("en"), config = (provisional?: string): GitGuardConfig => ({ v: 1, ctx: { ...own, ...(provisional ? { provisional } : {}) }, texts });
    const claude = (claudeGitGuardHooks({ runDir: run, memberId: "m_pay", config: config(), timeoutSec: 5 }) as { PreToolUse: { hooks: { command: string }[] }[] }).PreToolUse[0]!.hooks[0]!.command;
    const agy = (geminiToolHookSet({ runDir: run, cwd: wt, injectDir, gitGuard: config() }).PreToolUse as { hooks: { command: string }[] }[])[0]!.hooks[0]!.command;
    const viaClaude = async (command: string) => (await runScript(claude, JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: wt }))).out;
    const viaAgy = async (command: string) => JSON.parse((await runScript(agy, JSON.stringify({ hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: command }, id: "c" }, workspacePaths: [injectDir, wt], cwd: injectDir }))).out || "{}");
    for (const command of ["npm publish", "vercel --prod", "npm run build && mv a b"]) {
      expect(await viaClaude(command)).toBe("");
      expect((await viaAgy(command)).decision).not.toBe("deny");
    }
    writeGitGuardConfig(run, "m_pay", config("d_1"));
    geminiToolHookSet({ runDir: run, cwd: wt, injectDir, gitGuard: config("d_1") });
    for (const command of ["npm publish", "vercel --prod", "git push", "bash -c 'firebase deploy'"]) {
      expect(await viaClaude(command)).toContain("recommendation of decision #d_1");
      expect(await viaAgy(command)).toMatchObject({ decision: "deny", reason: expect.stringContaining("#d_1") });
    }
    expect(await viaClaude("npm test")).toBe("");
  }, 60_000);
});

describe("문구", () => {
  test("막기 모듈에는 사용자·AI 가 읽는 한글 글이 문구 표 밖에 박혀 있지 않다(주석 제외)", async () => {
    const ts = (await import("typescript")).default;
    const found: string[] = [];
    for (const file of ["server/git-guard.ts"]) {
      const source = ts.createSourceFile(file, readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: import("typescript").Node) => {
        if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /[가-힣]/.test(node.text)) {
          // 스크립트 글(String.raw) 안의 한글은 주석뿐이다. 주석 줄을 빼고 본다.
          const lines = node.text.split("\n").filter(line => /[가-힣]/.test(line) && !/^\s*\/\//.test(line) && !/\/\/[^'"`]*[가-힣]/.test(line));
          if (lines.length) found.push(`${file}: ${lines.join(" / ").slice(0, 120)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
    for (const lang of ["ko", "en"] as const) for (const [code, text] of Object.entries(guardTexts(lang))) expect({ code, empty: !text }).toEqual({ code, empty: false });
  });
});
