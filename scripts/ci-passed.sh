#!/bin/bash
# 이 커밋에서 ci 워크플로가 이미 모두 통과했는가. release.yml 이 같은 시험을 두 번 돌리지 않으려고 묻고, 태그를 올리기 전에 사람도 쓴다.
#
#   bash scripts/ci-passed.sh [커밋] [저장소]     기본: HEAD, yehsung/IAMCEO
#
# 통과했으면 true 를 찍고 0, 아니거나 확실하지 않으면 false 를 찍고 1 로 끝난다(돌고 있음, 취소됨, gh 가 없거나 답을 못 읽음도 false).
# 커밋이 정확히 같은 실행만 센다. PR 실행은 합친 커밋을 시험하므로 세지 않고, 다른 저장소(fork)의 실행도 세지 않는다.
set -u
sha=${1:-$(git rev-parse HEAD 2>/dev/null || true)} repo=${2:-${GITHUB_REPOSITORY:-yehsung/IAMCEO}}
no() { printf 'ci: %s\n' "$1" >&2; echo false; exit 1; }
printf '%s\n' "$sha" | grep -Eq '^[0-9a-f]{40}$' || no "커밋 번호 40자리가 필요합니다"
runs=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?head_sha=$sha&per_page=50" 2>/dev/null) || no "실행 기록을 읽지 못했습니다"
passed=$(printf '%s' "$runs" | python3 -c '
import json, sys
sha, repo = sys.argv[1:]
print(any(run.get("head_sha") == sha and run.get("path", "").split("@")[0] == ".github/workflows/ci.yml"
          and run.get("status") == "completed" and run.get("conclusion") == "success"
          and run.get("event") in ("push", "workflow_dispatch")
          and (run.get("head_repository") or {}).get("full_name", "").lower() == repo.lower()
          for run in json.load(sys.stdin)["workflow_runs"]))
' "$sha" "$repo" 2>/dev/null) || no "실행 기록을 해석하지 못했습니다"
[ "$passed" = True ] || no "이 커밋에서 통과한 ci 실행이 없습니다"
echo true
