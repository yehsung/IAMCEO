#!/bin/bash
# 비서(아잉이)와의 대화를 진짜 AI 로 시험한다. 지어낸 가게의 상황을 만들고 대표처럼 말을 걸어, 비서가 부른 도구와 서버에 남은 것(요청, 결재, 예약, 기억)과 답을 채점한다.
# --yes 와 --tone 은 이 Mac 에 로그인된 계정의 사용량을 쓴다. 고칠 때 보는 것 261개, 끝까지 보지 않는 것은 첫째 벌 100개와 둘째 벌 60개다.
#
#   bash scripts/talk-eval/run.sh --yes                       Gemini 비서(제품의 기본 모델)로 고칠 때 보는 261개
#   bash scripts/talk-eval/run.sh --yes --cli claude          Claude 비서(제품의 기본 모델과 생각 깊이)로
#   bash scripts/talk-eval/run.sh --yes --group vague,decide  일부 갈래만. --only vague-page,fix-time 처럼 문제를 골라도 된다
#   bash scripts/talk-eval/run.sh --yes --shard 1/3           셋으로 나눈 첫째 몫. 다른 창에서 2/3, 3/3 을 함께 돌린다(서버와 엔진이 따로다)
#   bash scripts/talk-eval/run.sh --tone                      돌린 답의 말투와 자연스러움을 Claude 가 매긴다(1~5점). 아직 매기지 않은 것만
#   bash scripts/talk-eval/run.sh --report                    돌리지 않고 결과만 본다. --all 을 붙이면 맞은 답도 보인다
#   bash scripts/talk-eval/run.sh --rejudge                   AI 를 다시 부르지 않고, 들은 것(<이름>.heard.jsonl)을 지금의 채점 기준으로 다시 채점한다. 채점이 틀렸을 때
#   bash scripts/talk-eval/run.sh --yes --held-out            끝까지 보지 않는 100개. 갈래마다 몇 개 맞았는지만 보이고 문제와 답은 보이지 않는다
#   bash scripts/talk-eval/run.sh --yes --held-out-2          둘째 벌 60개(약점 셋 30, 대화 전반 30). 첫째 벌은 답을 이미 읽어 새 문제로 쓸 수 없다
#   bash scripts/talk-eval/run.sh --yes --cli claude --group sure,same,undo --rounds 3   약점 셋(되묻기, 결재 답과 새 일, 끝난 일 되돌리기)만 세 번씩
#
# - 비서의 지침을 고치는 사람과 AI 는 held-out.ts, held-out-2.ts 와 그 결과 파일을 열지 않는다. 보고 고치면 새 문제에도 잘하는지 알 수 없다. 마지막에 한 번만 돌린다.
# - 중간에 멈춰도 된다. 결과는 문제마다 .tmp/talk-eval/<이름>.jsonl(--name 으로 바꿈, 처음은 base)에 한 줄씩 남고(git 에는 들어가지 않는다), 같은 명령을 다시 부르면 남은 것만 돈다.
# - 틀렸다고 나온 답은 먼저 읽는다. 채점이 틀린 것이면 문제의 기준(questions.ts 의 or, may)이나 judge.ts 를 고치고 --rejudge 한다.
# - 지침이나 도구를 고친 뒤에는 --name 을 새로 정한다. 고치기 전의 결과와 섞이지 않게.
# - 종료 코드: 0 끝까지 돎(점수와 상관없다), 2 시작하지 못했거나 이어서 실패해 멈춤, 3 아직 덜 돎. 사용 한도(429)에 걸리면 바로 멈춘다.
# - 시험 서버와 시험 엔진, 지어낸 자료만 쓴다. 포트는 비어 있는 것이고 소켓과 엔진 상태는 이 폴더의 .tmp 안이다. PM 과 팀장은 띄우지 않는다.
# - CORE_BIN: 실행 엔진의 자리. 없으면 이 저장소의 .runtime 에서 찾는다.
# - 깨끗한 환경으로 부르되 USER 는 꼭 넘긴다. 없으면 Claude 가 키체인에 이름 없는 항목을 만들어 다른 앱의 로그인이 깨진다.
set -euo pipefail
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ -n "${USER:-}" ] && [ -n "${HOME:-}" ] || { echo "USER 나 HOME 이 비어 있습니다. 보통 셸에서 다시 실행하세요." >&2; exit 2; }
exec env -i HOME="$HOME" USER="$USER" LOGNAME="${LOGNAME:-$USER}" SHELL="${SHELL:-/bin/zsh}" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-ko_KR.UTF-8}" SSH_AUTH_SOCK="${SSH_AUTH_SOCK:-}" PATH="$PATH" ${CORE_BIN:+CORE_BIN="$CORE_BIN"} \
  "${BUN:-bun}" "$HERE/run.ts" "$@"
