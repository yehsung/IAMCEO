#!/bin/bash
# 비서 대화의 긴 승인 카드에서 '허용'을 누르면 멈추는지, 고치기 전 코드와 고친 코드에서 견준다. 앱 빌드와는 상관없는 시험 도구다.
#   run.sh <old|new|커밋> <unit|ui|mac|check> [-without 이름,이름] [시험 이름...]
#     old   = 0.3.4 에 시험과 샘플만 얹은 것      new = 지금 커밋(HEAD)
#     unit  = iPhone 시뮬레이터 XCTest,  ui = 시뮬레이터에서 실제로 누르기,  mac = Mac XCTest,  check = 소스만 준비해 본다(빌드 없음)
#     -without: 고침을 빼 보기. card(정한 높이) steps(움직임 끔) writes(자리 남기기) follow(따라가기) settle(마무리 한 번) cost(셈 줄이기)
#               card·steps 는 시트 닫기까지, writes·follow 는 마무리 한 번까지 함께 빠진다(뒤 커밋이 같은 줄을 고쳤다).
#   앞에 붙이는 값: ITER=12(iPhone 시험을 12번 되풀이) SIM=<시뮬레이터 UDID> HEAVY=<차례를 지키는 스크립트> ACTION=build-for-testing(시뮬레이터를 켜지 않고 빌드만) WORK=<빌드 폴더를 따로>
#   run.sh clean = 빌드 폴더(약 3GB)와 결과를 지운다
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd); W=${WORK:-$ROOT/.tmp/approve}
[ "${1:-}" = clean ] && { rm -rf "$W"; exit; }
[ $# -ge 2 ] || { sed -n 2,9p "$0"; exit 2; }
case $2 in unit|ui|mac|check) ;; *) echo "모르는 종류: $2" >&2; exit 2;; esac
if [ "$2" != check ] && [ -z "${APPROVE_TURN:-}" ]; then
  # 무거운 빌드는 차례를 지키는 스크립트를 거친다. 찾지 못하면 그냥 돌리지 않고 멈춘다.
  for f in "${HEAVY:-}" "$ROOT/../deploy-tools/heavy.sh" "$ROOT/.pumasi/deploy-tools/heavy.sh"; do
    [ -n "$f" ] && [ -x "$f" ] && exec "$f" env APPROVE_TURN=1 bash "$0" "$@"
  done
  echo "heavy.sh 를 찾지 못했습니다. HEAVY=<경로> 로 알려 주세요" >&2; exit 2
fi
SAMPLE=354da1a  # 시험과 샘플을 처음 만든 커밋
# 고침 → 되돌릴 커밋(나중 것부터). 뒤 커밋이 앞 고침의 줄을 다시 고쳤으면 함께 되돌린다.
shas() { case $1 in cost) echo 3c4b907;; settle) echo 9b49534;; follow) echo 9b49534 6573282;; writes) echo 9b49534 d16ff59;; steps) echo 50659fb 347107d;; card) echo 4b23e8b 50659fb bd2f1c6;; *) echo "모르는 이름: $1" >&2; return 1;; esac; }
WHO=$1; KIND=$2; shift 2; OUT=""; [ "${1:-}" = -without ] && { OUT=${2:-}; shift 2; }
for n in $(echo "$OUT" | tr , ' '); do shas "$n" >/dev/null || exit 2; done
case $WHO in old) REV=702e90e;; new) REV=HEAD;; *) REV=$WHO;; esac
# 고침을 빼 보는 패치는 대화 화면이 한 파일이던 때의 줄에 맞는다. 화면을 여러 파일로 나누기 바로 앞 커밋(고침은 모두 들어 있다)에서 뺀다.
[ -n "$OUT" ] && [ "$WHO" = new ] && REV=8f6f9e6
NAME=$WHO-$KIND${OUT:+-without-$OUT}; mkdir -p "$W/out"; rm -rf "$W/stage"; mkdir -p "$W/stage" "$W/src"
git -C "$ROOT" archive "$REV" native shared tests/fixtures | tar -x -C "$W/stage" || exit 1
put() { git -C "$ROOT" show "$1" -- "$3" > "$W/one.patch" && (cd "$W/stage" && patch -s -p1 $2 < "$W/one.patch") || { echo "패치 실패: $1 $2" >&2; exit 1; }; }
T=native/Tests/IAMCEOTests
[ -e "$W/stage/$T/ApprovalFreezeTests.swift" ] || put $SAMPLE "" native
# 어느 코드든 같은 자로 잰다: 멈춤 시험은 늘 지금 폴더의 것을 쓴다.
cp "$ROOT/$T/ApprovalFreezeTests.swift" "$W/stage/$T/"
BACK=" "
for n in $(echo "$OUT" | tr , ' '); do for s in $(shas "$n"); do case $BACK in *" $s "*) ;; *) BACK="$BACK$s ";; esac; done; done
for s in 4b23e8b 50659fb 9b49534 3c4b907 6573282 d16ff59 347107d bd2f1c6; do
  # 되돌린 고침을 보는 시험은 컴파일되지 않으므로 앱 코드만 되돌리고 그 시험 파일은 뺀다.
  case $BACK in *" $s "*) put $s -R native/Sources; rm -f "$W/stage/$T/ApprovalReadingTests.swift" "$W/stage/$T/ChatThreadLayoutTests.swift";; esac
done
find "$W/stage" \( -name '*.orig' -o -name '*.rej' \) -delete
rsync -rc --delete --exclude .build --exclude '*.xcodeproj' "$W/stage/native/" "$W/src/native/"; rsync -rc --delete "$W/stage/shared/" "$W/src/shared/"; mkdir -p "$W/src/tests"; rsync -rc --delete "$W/stage/tests/fixtures/" "$W/src/tests/fixtures/"; rm -rf "$W/stage" "$W/one.patch"
[ "$KIND" = check ] && { echo "== $NAME: 소스 준비됨 $W/src"; exit; }
LOG=$W/out/$NAME.log; N=$W/src/native
sum() { echo "== $NAME: 통과 $(grep -acE "^Test Case.* passed" "$LOG") 실패 $(grep -acE "^Test Case.* failed" "$LOG")  기록 $LOG"
  LC_ALL=C grep -aE "\[승인|error: |^Test Case.*(passed|failed|skipped)|Restarting after" "$LOG" | sed -E 's#^/.*/([A-Za-z]+\.swift)#\1#' | cut -c1-260 | awk '!s[$0]++' | head -60; }
if [ "$KIND" = mac ]; then
  A=(--package-path "$N" --scratch-path "$W/mac" --jobs 3); F="Approval(Freeze|Reading)Tests"; [ $# -gt 0 ] && F=$(IFS='|'; echo "$*")
  swift build --build-tests "${A[@]}" > "$LOG" 2>&1 || { LC_ALL=C grep -a "error:" "$LOG" | sort -u | head -20; exit 1; }
  script -q /dev/null swift test --skip-build "${A[@]}" --filter "$F" < /dev/null 2>&1 | tr -d '\r' > "$LOG"; R=${PIPESTATUS[0]}; sum; exit "$R"
fi
U=${SIM:-$(xcrun simctl list devices available | sed -nE 's/^ +iPhone .*\(([0-9A-F-]{36})\) \(Shutdown\).*/\1/p' | tail -1)}
[ -n "$U" ] || { echo "쓸 수 있는 iPhone 시뮬레이터가 없습니다(SIM=<UDID>)" >&2; exit 2; }
if [ "$KIND" = ui ]; then
  python3 - "$N/project.yml" "$HERE" <<'P'
import re, sys
path, ui = sys.argv[1:]
s = open(path).read()
s = re.sub(r'(?m)^targets:\n', lambda m: '''targets:
  ApproveUI:
    type: bundle.ui-testing
    platform: iOS
    sources: [{path: %s, excludes: ["*.sh"]}]
    dependencies: [{target: IAMCEO-iOS-TestHost}]
    settings: {base: {GENERATE_INFOPLIST_FILE: YES, TEST_TARGET_NAME: IAMCEO-iOS-TestHost, PRODUCT_BUNDLE_IDENTIFIER: com.iamceo.approveui, SWIFT_VERSION: '5.0', CODE_SIGNING_ALLOWED: 'NO'}}
''' % ui, s, count=1)
s = re.sub(r'(?m)^schemes:\n', lambda m: '''schemes:
  ApproveUI:
    build: {targets: {ApproveUI: all, IAMCEO-iOS-TestHost: all}}
    test: {targets: [ApproveUI]}
''', s, count=1)
open(path, 'w').write(s)
P
  SCHEME=ApproveUI; B=ApproveUI; SET=(ApproveUITests)
  mkdir -p "$W/out/$NAME"; export TEST_RUNNER_APPROVE_SHOTS="$W/out/$NAME"
else SCHEME=IAMCEO-iOS-Tests; B=IAMCEOTests-iOS; SET=(ApprovalFreezeTests); [ -e "$N/Tests/IAMCEOTests/ApprovalReadingTests.swift" ] && SET+=(ApprovalReadingTests); fi
[ $# -gt 0 ] && SET=("$@")
F=(); for t in "${SET[@]}"; do F+=("-only-testing:$B/$t"); done
xcodegen generate --spec "$N/project.yml" --project "$N" --quiet || exit 1
xcodebuild -project "$N/IAMCEO.xcodeproj" -scheme $SCHEME -configuration Debug -destination "platform=iOS Simulator,id=$U" -derivedDataPath "$W/dd" -jobs 3 \
  -test-timeouts-enabled YES -default-test-execution-time-allowance 240 -maximum-test-execution-time-allowance 300 CODE_SIGNING_ALLOWED=NO ${ITER:+-test-iterations "$ITER"} "${F[@]}" "${ACTION:-test}" > "$LOG" 2>&1; R=$?
sum; [ "$KIND" = ui ] && echo "사진 $W/out/$NAME"; exit $R
