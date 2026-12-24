#!/bin/bash
# 비서가 지난 기록을 잘 찾고, 없는 것을 지어내지 않고, 잊으라고 한 말을 다시 꺼내지 않는지 실제 비서로 잰다.
# --yes 는 이 Mac 에 로그인된 계정의 사용량을 쓴다. 한 바퀴는 질문 102개, 대표의 말 112번이다.
#
#   bash scripts/recall-eval/run.sh --rehearse                AI 없이 흉내 비서로 돌려 도구가 도는지 본다
#   bash scripts/recall-eval/run.sh --yes                     Gemini 기본 모델로 세 바퀴
#   bash scripts/recall-eval/run.sh --yes --cli claude --model sonnet --effort low      claude | codex | gemini
#   bash scripts/recall-eval/run.sh --yes --off --rounds 1    기능을 끈 채 한 바퀴(답 시간을 견준다)
#   bash scripts/recall-eval/run.sh --yes --group none,secret 일부 묶음만. --only find-box 처럼 질문 하나만도 된다
#   bash scripts/recall-eval/run.sh --report                  돌리지 않고 지금까지의 결과만 본다(--cli, --model, --rounds 를 돌릴 때와 같게)
#
# - 중간에 멈춰도 된다. 결과는 한 질문이 끝날 때마다 .tmp/recall-eval/results.jsonl(--out 으로 바꿈)에 한 줄씩 남고, 같은 명령을 다시 부르면 남은 것만 돈다.
# - 비서의 지침이나 도구를 고친 뒤에는 결과 파일을 새로 정한다(--out). 고치기 전의 결과와 섞이지 않게.
# - 종료 코드: 0 켜는 기준을 채움, 1 못 채움, 2 시작하지 못했거나 이어서 실패해 멈춤, 3 아직 덜 돎.
# - 시험 서버와 시험 엔진, 지어낸 자료만 쓴다. 포트는 비어 있는 것이고 소켓과 엔진 상태는 이 폴더의 .tmp 안이다. 총괄과 팀장은 띄우지 않는다.
# - CORE_BIN: 실행 엔진의 자리. 없으면 이 저장소의 .runtime 에서 찾는다.
# - USER 를 지우지 않는다. 지우면 Claude 가 키체인에 이름 없는 항목을 만들어 다른 앱의 로그인이 깨진다. 그래서 env -i 로 부르지 않는다.
set -euo pipefail
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ -n "${USER:-}" ] || { echo "USER 가 비어 있습니다. 보통 셸에서 다시 실행하세요." >&2; exit 2; }
# 바깥 Claude Code 세션과 라이브 엔진의 값이 새지 않게 그것만 지운다. 나머지 환경은 그대로다.
for name in $(env | awk -F= '/^(CLAUDECODE|CLAUDE_CODE_|HC_|HERDR_|IAMCEO_)/{print $1}'); do unset "$name"; done
exec "${BUN:-bun}" "$HERE/run.ts" "$@"
