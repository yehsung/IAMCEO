#!/bin/bash
# 이 Mac 에서 소스로 도는 IAMCEO 서버(launchd 서비스)를 새 커밋으로 올린다. 감독자가 직접 부른다.
#
#   bash scripts/deploy-live.sh <지금 커밋> <올릴 커밋이나 브랜치> [--dry-run] [--live 폴더] [--port 번호] [--label 이름]
#
# 차례: 라이브 폴더 상태 확인 → DB·서비스 설정·지금 커밋 백업(백업 검사까지) → 앞으로만 합치기 → 서비스 다시 시작 → 응답·로그·팀원 확인.
# - 라이브 폴더는 서비스 설정(plist)에서 읽는다. --live 나 IAMCEO_LIVE_DIR 로 바꾼다. 데이터 폴더(IAMCEO_HOME)와 포트도 서비스 설정을 따른다.
# - <지금 커밋>은 라이브에 떠 있다고 알고 있는 커밋(7자리 이상)이다. 다르면 아무것도 하지 않는다(다른 사람이 먼저 올린 경우).
# - 하나라도 어긋나면 그 자리에서 멈춘다. 끝에 되돌리는 명령을 보인다(스스로 되돌리지 않는다).
# - --dry-run 은 읽기만 하는 확인(폴더·커밋)을 하고 나머지는 할 일만 보인다. 백업·합치기·다시 시작을 하지 않는다.
set -u
usage() { sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
stop() { printf '중단: %s\n' "$*" >&2; exit 1; }
OLD="" TO="" DRY=0 LIVE=${IAMCEO_LIVE_DIR:-} PORT="" LABEL=com.iamceo.server
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --live|--port|--label)
      [ "$#" -ge 2 ] || usage
      case "$1" in --live) LIVE=$2 ;; --port) PORT=$2 ;; --label) LABEL=$2 ;; esac
      shift ;;
    -*) usage ;;
    *) if [ -z "$OLD" ]; then OLD=$1; elif [ -z "$TO" ]; then TO=$1; else usage; fi ;;
  esac
  shift
done
if [ -z "$OLD" ] || [ -z "$TO" ]; then usage; fi
printf '%s\n' "$OLD" | grep -Eq '^[0-9a-f]{7,40}$' || stop "지금 커밋은 7자리 이상의 커밋 번호로 적습니다: $OLD"

# 할 일 한 줄. dry-run 이면 보이기만 한다.
show() { if [ "$DRY" = 1 ]; then printf '[dry-run] %s\n' "$*"; else printf '== %s\n' "$*"; fi; }
live_git() { git --no-optional-locks -C "$LIVE" "$@"; }

PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
[ -f "$PLIST" ] && [ ! -L "$PLIST" ] || stop "서비스 설정이 없습니다: $PLIST"
# 서비스가 실행하는 소스 폴더·데이터 폴더·포트. 접속 코드는 읽지도 찍지도 않는다.
FACTS=$(python3 - "$PLIST" "$HOME" <<'PY'
import json, os, plistlib, sys
plist = plistlib.load(open(sys.argv[1], "rb"))
env = plist.get("EnvironmentVariables") or {}
entry = next((a for a in plist.get("ProgramArguments") or [] if a.startswith("/") and a.endswith("/bin/iamceo.ts")), "")
data = env.get("IAMCEO_HOME") or os.path.join(sys.argv[2], ".iamceo")
port = env.get("IAMCEO_PORT")
if not port:
    try: port = json.load(open(os.path.join(data, "config.json"))).get("port")
    except Exception: port = None
print(os.path.dirname(os.path.dirname(entry)) if entry else "")
print(data)
print(port or 7878)
PY
) || stop "서비스 설정을 읽지 못했습니다: $PLIST"
SERVED=$(printf '%s\n' "$FACTS" | sed -n 1p)
DATA=$(printf '%s\n' "$FACTS" | sed -n 2p)
[ -n "$PORT" ] || PORT=$(printf '%s\n' "$FACTS" | sed -n 3p)
[ -n "$SERVED" ] || stop "이 서비스는 소스 폴더에서 돌지 않습니다(앱에 든 서버는 iamceo upgrade 로 올립니다)"
[ -n "$LIVE" ] || LIVE=$SERVED
[ "$(cd "$LIVE" 2>/dev/null && pwd -P)" = "$(cd "$SERVED" 2>/dev/null && pwd -P)" ] || stop "서비스가 도는 폴더($SERVED)와 다릅니다: $LIVE"
DBF="$DATA/iamceo.db"
[ -f "$DBF" ] || stop "DB 가 없습니다: $DBF"

[ -z "$(live_git status --porcelain)" ] || stop "라이브 폴더에 커밋하지 않은 변경이 있습니다"
[ "$(live_git rev-parse --abbrev-ref HEAD)" = main ] || stop "라이브 폴더가 main 이 아닙니다"
HEAD_NOW=$(live_git rev-parse HEAD) || stop "라이브 폴더의 커밋을 읽지 못했습니다"
case "$HEAD_NOW" in "$OLD"*) ;; *) stop "라이브의 커밋이 다릅니다(지금 $(printf '%.7s' "$HEAD_NOW"), 적은 것 $OLD)" ;; esac
NEW=$(live_git rev-parse --verify -q "$TO^{commit}") || stop "올릴 커밋을 찾지 못했습니다: $TO"
[ "$NEW" != "$HEAD_NOW" ] || stop "이미 그 커밋입니다"
live_git merge-base --is-ancestor "$HEAD_NOW" "$NEW" || stop "앞으로만 합칠 수 없습니다"
NEW7=$(printf '%.7s' "$NEW")
printf '라이브 %s, 데이터 %s, 포트 %s\n%s → %s (커밋 %s개)\n' "$LIVE" "$DATA" "$PORT" "$(printf '%.7s' "$HEAD_NOW")" "$NEW7" "$(live_git rev-list --count "$HEAD_NOW..$NEW")"

members() { sqlite3 "file:$DBF?mode=ro" "select status,count(*) from members group by 1" | tr '\n' ' '; echo; }
# 실행 엔진(팀원의 터미널을 쥔 프로세스)은 서버를 다시 시작해도 그대로여야 한다.
engines() { for p in $(pgrep -x herdr-core); do ps -o pid=,lstart= -p "$p"; done; }
TARGET="gui/$(id -u)/$LABEL"
BK="$DATA/backups/pre-$NEW7-$(date +%Y%m%d-%H%M%S)"

show "지금 팀원 상태와 실행 엔진 프로세스 보기"
ENGINES=""
if [ "$DRY" = 0 ]; then members; ENGINES=$(engines); printf '%s\n' "$ENGINES"; fi

show "백업: $BK (DB, 서비스 설정, 지금 커밋) + pragma quick_check"
if [ "$DRY" = 0 ]; then
  mkdir -m 700 -p "$BK" && sqlite3 "file:$DBF?mode=ro" ".backup '$BK/iamceo.db'" && cp -p "$PLIST" "$BK/" && printf '%s\n' "$HEAD_NOW" > "$BK/old-rev.txt" || stop "백업 실패"
  [ "$(sqlite3 "$BK/iamceo.db" 'pragma quick_check')" = ok ] || stop "백업 검사 실패"
  rm -f "$BK/iamceo.db-shm" "$BK/iamceo.db-wal"
fi

show "git -C $LIVE merge --ff-only $NEW7"
if [ "$DRY" = 0 ]; then
  git -C "$LIVE" merge --ff-only "$NEW" 2>&1 | tail -1
  [ "$(live_git rev-parse HEAD)" = "$NEW" ] || stop "합치기 실패"
fi

show "launchctl kickstart -k $TARGET"
ERRORS=0
if [ "$DRY" = 0 ]; then
  [ ! -f "$DATA/logs/server.err.log" ] || ERRORS=$(wc -l < "$DATA/logs/server.err.log")
  date; launchctl kickstart -k "$TARGET" || stop "서비스를 다시 시작하지 못했습니다. 커밋은 이미 $NEW7 입니다"
fi

show "http://127.0.0.1:$PORT/ 가 답할 때까지(최대 120초) 기다린 뒤 25초 더 지켜보기"
FAILED=0
if [ "$DRY" = 0 ]; then
  python3 - "$PORT" <<'PY' || FAILED=1
import sys, time, urllib.request
began = time.time()
while time.time() - began < 120:
    try:
        print("응답", urllib.request.urlopen("http://127.0.0.1:%s/" % sys.argv[1], timeout=2).status, "%.1f초" % (time.time() - began))
        break
    except Exception:
        time.sleep(.3)
else:
    print("응답 없음")
    sys.exit(1)
time.sleep(25)
PY
fi

show "확인: 커밋, 서비스 상태, 새 오류 줄, 팀원 상태, 실행 엔진이 그대로인지, 응답 시간 다섯 번"
if [ "$DRY" = 0 ]; then
  live_git log --oneline -1
  launchctl print "$TARGET" | grep -E "^[[:space:]]+pid|job state"
  grep -a "version=" "$DATA/logs/server.log" | tail -1 | cut -c1-200
  echo "-- 새 오류 줄"; tail -n +$((ERRORS + 1)) "$DATA/logs/server.err.log" 2>/dev/null | cut -c1-220 | tail -20
  members
  AFTER=$(engines); printf '%s\n' "$AFTER"
  [ "$AFTER" = "$ENGINES" ] || { echo "주의: 실행 엔진 프로세스가 바뀌었습니다. 팀원 터미널을 확인하세요"; FAILED=1; }
  for _ in 1 2 3 4 5; do curl -s -m 5 -o /dev/null -w "%{http_code} %{time_total}s  " "http://127.0.0.1:$PORT/"; done; echo
fi

# 0.3.5: 자료 그림을 파일로 옮긴 DB 는 그 방식을 모르는 옛 커밋이 열지 않는다. 옮기는 것은 배포 뒤의 일일 수 있어 늘 적는다.
show "되돌리기 전에: 자료 그림을 파일로 옮겼거나 새 자료의 그림을 따로 담게 켰으면(iamceo files pictures 로 확인) 지금 판에서 iamceo files pictures put-back 을 먼저 실행합니다. 하지 않으면 0.3.4 이하 서버는 뜨지 않습니다"
show "되돌리기(필요할 때 직접): git -C $LIVE reset --keep $(printf '%.7s' "$HEAD_NOW") && launchctl kickstart -k $TARGET   (DB 구조가 바뀐 판이면 서비스를 내리고 $BK/iamceo.db 로 복원. 그 뒤의 대화와 결재는 사라집니다)"
[ "$FAILED" = 0 ] || stop "올렸지만 확인이 끝나지 않았습니다. 위 내용을 보고 되돌릴지 정하세요"
