#!/bin/bash
# 이 Mac 에서 소스로 도는 IAMCEO 서버(launchd 서비스)를 새 커밋으로 올린다. 감독자가 직접 부른다.
#
#   bash scripts/deploy-live.sh <지금 커밋> <올릴 커밋이나 브랜치> [--dry-run] [--live 폴더] [--port 번호] [--label 이름]
#
# 차례: 라이브 폴더 상태 확인 → DB·서비스 설정·지금 커밋 백업(백업 검사까지) → DB 코드가 바뀌었으면 그 사본으로 예행 → 앞으로만 합치기 → 서비스 다시 시작 → 응답·로그·팀원 확인.
# - 라이브 폴더는 서비스 설정(plist)에서 읽는다. --live 나 IAMCEO_LIVE_DIR 로 바꾼다. 데이터 폴더(IAMCEO_HOME)와 포트도 서비스 설정을 따른다.
# - <지금 커밋>은 라이브에 떠 있다고 알고 있는 커밋(7자리 이상)이다. 다르면 아무것도 하지 않는다(다른 사람이 먼저 올린 경우).
# - 하나라도 어긋나면 그 자리에서 멈춘다. 끝에 되돌리는 명령을 보인다(스스로 되돌리지 않는다).
# - 예행이 실패하거나 새 서버가 뜨는 데 35초(IAMCEO_DEPLOY_REHEARSE_MAX)를 넘으면 합치기 전에 멈춘다(준비 확인은 120초까지만 기다린다).
#   떠 있는 팀원의 도구 부름은 서버가 다시 뜰 때까지 45초만 기다린다(bin/mcp-bridge.ts). 옛 서버가 꺼지는 시간을 빼고 정한 값이다.
# - 백업은 2분(IAMCEO_DEPLOY_BACKUP_MAX, 초)을 넘기면 그만두고, 만들다 만 백업 폴더를 지운다.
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
print((plist.get("ProgramArguments") or [""])[0])
PY
) || stop "서비스 설정을 읽지 못했습니다: $PLIST"
SERVED=$(printf '%s\n' "$FACTS" | sed -n 1p)
DATA=$(printf '%s\n' "$FACTS" | sed -n 2p)
[ -n "$PORT" ] || PORT=$(printf '%s\n' "$FACTS" | sed -n 3p)
RUNNER=$(printf '%s\n' "$FACTS" | sed -n 4p)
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
# 새 서버가 health 에서 스스로 말하는 판과 견준다('/' 는 준비 전에도, 꺼지는 중인 옛 서버도 200 을 준다).
VERSION=$(live_git show "$NEW:package.json" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])' 2>/dev/null)
[ -n "$VERSION" ] || stop "올릴 커밋의 판(package.json)을 읽지 못했습니다"
live_git diff --quiet "$HEAD_NOW" "$NEW" -- bun.lock || [ "${IAMCEO_DEPS_READY:-}" = "$NEW7" ] || stop "설치할 패키지가 바뀌었습니다(bun.lock). 이 도구는 패키지를 설치하지 않습니다. 라이브 폴더의 node_modules 를 새 bun.lock 에 맞춘 뒤 IAMCEO_DEPS_READY=$NEW7 을 붙여 다시 부르세요"
printf '라이브 %s, 데이터 %s, 포트 %s\n%s → %s (커밋 %s개)\n' "$LIVE" "$DATA" "$PORT" "$(printf '%.7s' "$HEAD_NOW")" "$NEW7" "$(live_git rev-list --count "$HEAD_NOW..$NEW")"

# 0.4.0: DB 의 표를 만드는 코드가 바뀌었는가. 바뀌었으면 백업 사본으로 먼저 올려 본다.
SCHEMA=0
live_git diff --quiet "$HEAD_NOW" "$NEW" -- server/db.ts 'server/db-*.ts' || SCHEMA=1
# 지금 판은 33 까지만 열고 올릴 판은 34 를 쓴다. 되돌릴 때 사본으로 돌아가지 않고 판 번호만 내린다.
STEP_DOWN=0
if live_git cat-file -e "$NEW:server/db-v34.ts" 2>/dev/null && ! live_git cat-file -e "$HEAD_NOW:server/db-v34.ts" 2>/dev/null; then STEP_DOWN=1; fi
if [ "$SCHEMA" = 1 ]; then
  # 백업, 예행 사본, 예행이 이주 앞에 뜨는 사본이 한때 함께 있다. WAL 몫까지 네 배를 본다.
  python3 - "$DBF" <<'PY' || stop "저장 공간을 비운 뒤 다시 부르세요"
import os, shutil, sys
size = sum(os.path.getsize(p) for p in (sys.argv[1], sys.argv[1] + "-wal") if os.path.exists(p))
free = shutil.disk_usage(os.path.dirname(sys.argv[1])).free
print("DB %.1fGB, 남은 공간 %.1fGB" % (size / 1e9, free / 1e9))
if free < size * 4:
    print("남은 공간이 DB 의 네 배보다 적습니다", file=sys.stderr); sys.exit(1)
PY
fi

members() { sqlite3 "file:$DBF?mode=ro" "select status,count(*) from members group by 1" | tr '\n' ' '; echo; }
# 실행 엔진(팀원의 터미널을 쥔 프로세스)은 서버를 다시 시작해도 그대로여야 한다. 이 데이터 폴더의 소켓을 쥔 것만 본다(시험 엔진이 함께 떠 있을 수 있다).
engines() { for p in $(lsof -t "$DATA"/run/core*.sock 2>/dev/null | sort -un); do ps -o pid=,lstart= -p "$p"; done; }
TARGET="gui/$(id -u)/$LABEL"
BK="$DATA/backups/pre-$NEW7-$(date +%Y%m%d-%H%M%S)"

show "지금 팀원 상태와 실행 엔진 프로세스 보기"
ENGINES=""
if [ "$DRY" = 0 ]; then members; ENGINES=$(engines); printf '%s\n' "$ENGINES"; fi

BACKUP_MAX=${IAMCEO_DEPLOY_BACKUP_MAX:-120}
# sqlite3 의 .backup 은 조금씩 나눠 복사해, 그 사이 서버가 DB 를 쓰면 처음부터 다시 한다. 여기서는 한 번에 모두 복사한다(pages=-1).
# 시간이 다 되면 SIGALRM 의 기본 동작이 이 프로세스를 끝낸다(복사 중에는 파이썬 처리기가 돌지 못한다).
copy_db() {
  python3 - "$DBF" "$BK/iamceo.db" "$BACKUP_MAX" <<'PY'
import signal, sqlite3, sys, urllib.parse
signal.signal(signal.SIGALRM, signal.SIG_DFL)
signal.alarm(int(sys.argv[3]))
source = sqlite3.connect("file:%s?mode=ro" % urllib.parse.quote(sys.argv[1]), uri=True)
target = sqlite3.connect(sys.argv[2])
source.backup(target, pages=-1)
target.close(); source.close()
PY
}
show "백업: $BK (DB, 서비스 설정, 지금 커밋) + pragma quick_check"
if [ "$DRY" = 0 ]; then
  mkdir -m 700 -p "$BK" || stop "백업 폴더를 만들지 못했습니다: $BK"
  copy_db && cp -p "$PLIST" "$BK/" && printf '%s\n' "$HEAD_NOW" > "$BK/old-rev.txt" || { rm -rf "$BK"; stop "백업을 만들지 못했습니다(DB 는 ${BACKUP_MAX}초까지 기다림). 라이브는 그대로입니다. 서버가 덜 바쁠 때 다시 부르세요"; }
  [ "$(sqlite3 "$BK/iamceo.db" 'pragma quick_check')" = ok ] || stop "백업 검사 실패"
  rm -f "$BK/iamceo.db-shm" "$BK/iamceo.db-wal"
fi

if [ "$SCHEMA" = 1 ]; then
  LIMIT=${IAMCEO_DEPLOY_REHEARSE_MAX:-35}
  show "예행: 올릴 코드로 백업 사본을 이주하고 띄워 본다(${LIMIT}초를 넘으면 멈춤)"
  if [ "$DRY" = 0 ]; then
    STAGE=$(mktemp -d "${TMPDIR:-/tmp}/iamceo-deploy.XXXXXX") || stop "예행 폴더를 만들지 못했습니다"
    live_git archive "$NEW" | tar -x -C "$STAGE" && ln -s "$LIVE/node_modules" "$STAGE/node_modules" || { rm -rf "$STAGE"; stop "올릴 코드를 풀지 못했습니다"; }
    TOOK=$(cd "$STAGE" && nice "$RUNNER" "$STAGE/bin/iamceo.ts" db rehearse "$BK/iamceo.db" 2>&1)
    MS=$(printf '%s\n' "$TOOK" | sed -n 's/^startup_ms=\([0-9][0-9]*\)$/\1/p' | tail -1)
    rm -rf "$STAGE"
    rm -f "$BK/iamceo.db-shm" "$BK/iamceo.db-wal"
    [ -n "$MS" ] || { printf '%s\n' "$TOOK" | tail -5; stop "예행이 실패했습니다. 라이브는 그대로입니다"; }
    echo "예행에서 뜨는 데 $((MS / 1000))초"
    [ "$MS" -le $((LIMIT * 1000)) ] || stop "예행에서 뜨는 데 $((MS / 1000))초가 걸렸습니다(${LIMIT}초까지). 라이브는 그대로입니다. 더 걸리면 일하던 팀원의 도구 호출이 실패할 수 있습니다. 서버가 덜 바쁠 때 다시 하거나, 대표에게 알리고 시간을 정한 뒤 IAMCEO_DEPLOY_REHEARSE_MAX 와 IAMCEO_DEPLOY_WAIT 를 늘려 다시 부르세요"
  fi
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

WATCH=${IAMCEO_DEPLOY_WATCH:-25}
show "http://127.0.0.1:$PORT/api/health 가 $VERSION 이라고 답할 때까지(최대 ${IAMCEO_DEPLOY_WAIT:-120}초) 기다린 뒤 ${WATCH}초 더 지켜보고 다시 확인"
FAILED=0
if [ "$DRY" = 0 ]; then
  python3 - "$PORT" "$VERSION" "${IAMCEO_DEPLOY_WAIT:-120}" "$WATCH" <<'PY' || FAILED=1
import json, sys, time, urllib.request
port, want, limit, watch = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4])
def health():
    try:
        with urllib.request.urlopen("http://127.0.0.1:%s/api/health" % port, timeout=5) as answer: got = json.load(answer)
        return "" if got.get("ok") is True and got.get("version") == want else "다른 판 %s" % got.get("version")
    except Exception as error: return "답 없음(%s)" % type(error).__name__
began = time.time()
while True:
    why = health()
    if not why: break
    if time.time() - began >= limit:
        print("주의: 새 서버가 준비되지 않았습니다: %s" % why); sys.exit(1)
    time.sleep(.3)
print("응답 %s %.1f초" % (want, time.time() - began), flush=True)
time.sleep(watch)
# 바쁜 때의 늦은 답 하나로 틀렸다고 하지 않게 세 번까지 본다.
for _ in range(3):
    why = health()
    if not why: break
    time.sleep(1)
if why:
    print("주의: 뜬 뒤에 서버가 멈췄습니다: %s" % why); sys.exit(1)
PY
fi

show "확인: 커밋, 서비스 상태, 새 오류 줄, 팀원 상태, 실행 엔진이 그대로인지, 응답 시간 다섯 번"
if [ "$DRY" = 0 ]; then
  live_git log --oneline -1
  launchctl print "$TARGET" | grep -E "^[[:space:]]+pid|job state"
  grep -a "version=" "$DATA/logs/server.log" | tail -1 | cut -c1-200
  # 0.4.0: 비서 없이 쓰던 프로젝트가 있던 서버에서만 나온다. 바꾸지 못한 곳의 까닭은 점검표의 '비서' 줄에도 있다.
  echo "-- 비서로 바꾼 프로젝트"; tail -n 400 "$DATA/logs/server.log" 2>/dev/null | grep -a "\[비서 전환\] 전환" | tail -1 | cut -c1-200
  echo "-- 새 오류 줄"; tail -n +$((ERRORS + 1)) "$DATA/logs/server.err.log" 2>/dev/null | cut -c1-220 | tail -20
  members; echo "(PM과 비서, 본사 AI는 새 도구를 받으러 쉬는 때 한 번 다시 열리고, 하루 넘게 쉰 팀장은 저절로 잠듭니다. git 프로젝트의 팀장도 쉬는 때 같은 대화로 한 번 다시 열립니다(한 번에 둘씩). 위 숫자가 달라져도 이상이 아닙니다)"
  AFTER=$(engines); printf '%s\n' "$AFTER"
  [ "$AFTER" = "$ENGINES" ] || { echo "주의: 실행 엔진 프로세스가 바뀌었습니다. 팀원 터미널을 확인하세요"; FAILED=1; }
  for _ in 1 2 3 4 5; do curl -s -m 5 -o /dev/null -w "%{http_code} %{time_total}s  " "http://127.0.0.1:$PORT/"; done; echo
fi

# 0.3.5: 자료 그림을 파일로 옮긴 DB 는 그 방식을 모르는 옛 커밋이 열지 않는다. 옮기는 것은 배포 뒤의 일일 수 있어 늘 적는다.
show "되돌리기 전에: 자료 그림을 파일로 옮겼거나 새 자료의 그림을 따로 담게 켰으면(iamceo files pictures 로 확인) 지금 판에서 iamceo files pictures put-back 을 먼저 실행합니다. 하지 않으면 0.3.4 이하 서버는 뜨지 않습니다"
OLD7=$(printf '%.7s' "$HEAD_NOW")
if [ "$STEP_DOWN" = 1 ]; then
  show "되돌리기(필요할 때 직접): launchctl bootout $TARGET; IAMCEO_HOME='$DATA' '$RUNNER' '$LIVE/bin/iamceo.ts' db step-down 33 --close-cards --stop-programs && git -C '$LIVE' reset --keep $OLD7; launchctl bootstrap gui/$(id -u) '$PLIST'   (DB 를 사본으로 바꾸지 않고 판 번호만 내려 그 뒤의 대화와 결재가 남습니다. 켜 둔 프로그램도 꺼집니다. 막히면 까닭을 보이고 지금 판이 그대로 다시 뜹니다. 그때 $BK/iamceo.db 로 복원하는 것은 대표가 정합니다: 그 뒤의 대화가 사라집니다)"
else
  show "되돌리기(필요할 때 직접): git -C $LIVE reset --keep $OLD7 && launchctl kickstart -k $TARGET   (DB 구조가 바뀐 판이면 서비스를 내리고 $BK/iamceo.db 로 복원. 그 뒤의 대화와 결재는 사라집니다)"
fi
show "되돌린 뒤: PM과 비서, 본사 AI는 새 판의 도구를 쥐고 있어 도구 호출이 거절될 수 있습니다. 쉬는 때 한 번 재웠다 깨우세요"
[ "$FAILED" = 0 ] || stop "올렸지만 확인이 끝나지 않았습니다. 위 내용을 보고 되돌릴지 정하세요"
