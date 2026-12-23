#!/bin/bash
# 이 Mac 에서 빌드한 앱(bun run build:native)에 배포 서명을 하고 설치된 앱과 바꾼다. 서명이 먼저, 설치가 나중이다.
#
#   bash scripts/install-mac.sh <빌드한 IAMCEO.app> [--dry-run] [--version X.Y.Z] [--installed /Applications/IAMCEO.app]
#
# 서명하지 않은(ad-hoc) 앱을 그대로 넣으면 macOS 가 저장된 접속 코드를 다른 앱의 것으로 보고 키체인 창을 띄운 채 앱이 멈춘다.
# 그래서 서명한 앱의 조건(designated requirement)과 서버 실행 파일의 권한이 설치된 앱과 같을 때만 바꾼다.
# - 서명 인증서: SIGN_IDENTITY(인증서 이름 전체), 없으면 키체인의 Developer ID Application 가운데 설치된 앱과 같은 팀의 것.
#   팀과 서버 실행 파일의 권한은 설치된 앱에서 읽는다. 처음 설치하는 Mac 은 install.sh 를 쓴다.
# - 이미 같은 조건으로 서명된 앱(release-mac.ts 가 만든 것)은 다시 서명하지 않는다.
# - 앞 앱은 데이터 폴더의 backups/app-pre-<판>-<시각>/ 로 옮겨 둔다. 바꾸기에 실패하면 제자리로 돌려놓는다.
# - --dry-run 은 읽기만 하는 확인을 하고 나머지는 할 일만 보인다. 서명·앱 끄기·옮기기·열기를 하지 않는다.
set -u
usage() { sed -n '2,4p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
stop() { printf '중단: %s\n' "$*" >&2; exit 1; }
APP="" DRY=0 WANT="" TARGET=/Applications/IAMCEO.app
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --version|--installed)
      [ "$#" -ge 2 ] || usage
      case "$1" in --version) WANT=$2 ;; --installed) TARGET=$2 ;; esac
      shift ;;
    -*) usage ;;
    *) [ -z "$APP" ] || usage; APP=${1%/} ;;
  esac
  shift
done
[ -n "$APP" ] || usage
show() { if [ "$DRY" = 1 ]; then printf '[dry-run] %s\n' "$*"; else printf '== %s\n' "$*"; fi; }
pause() { python3 -c "import sys,time;time.sleep(float(sys.argv[1]))" "$1"; }

DAEMON=Contents/Resources/runtime/iamceo
info() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null; }
team() { codesign -dv "$1" 2>&1 | sed -n 's/^TeamIdentifier=//p' | grep -v '^not set$'; }
requirement() { codesign -d -r- "$1" 2>&1 | grep designated; }
rights() { codesign -d --entitlements - --xml "$1/$DAEMON" 2>/dev/null; }

[ -d "$APP" ] && [ ! -L "$APP" ] && [ -f "$APP/$DAEMON" ] || stop "빌드한 앱이 아닙니다: $APP"
[ -d "$TARGET" ] && [ ! -L "$TARGET" ] || stop "설치된 앱이 없습니다: $TARGET (처음 설치는 install.sh 를 씁니다)"
[ "$(cd "$APP" && pwd -P)" != "$(cd "$TARGET" && pwd -P)" ] || stop "빌드한 앱과 설치된 앱이 같은 폴더입니다"
BUNDLE=$(info "$TARGET" CFBundleIdentifier)
[ -n "$BUNDLE" ] && [ "$(info "$APP" CFBundleIdentifier)" = "$BUNDLE" ] || stop "설치된 앱과 다른 앱입니다"
VERSION=$(info "$APP" CFBundleShortVersionString)
[ -n "$VERSION" ] || stop "앱의 판을 읽지 못했습니다"
[ -z "$WANT" ] || [ "$WANT" = "$VERSION" ] || stop "앱의 판이 다릅니다($VERSION, 적은 것 $WANT)"
TEAM=$(team "$TARGET")
[ -n "$TEAM" ] || stop "설치된 앱에 배포 서명이 없어 같은 서명인지 견줄 수 없습니다"
REQUIREMENT=$(requirement "$TARGET"); RIGHTS=$(rights "$TARGET")
[ -n "$REQUIREMENT" ] && [ -n "$RIGHTS" ] || stop "설치된 앱의 서명 조건을 읽지 못했습니다"
BEFORE=$(info "$TARGET" CFBundleShortVersionString)
printf '설치된 앱 %s → 새 앱 %s\n' "$BEFORE" "$VERSION"
if [ -z "$WANT" ] && [ "$BEFORE" != "$VERSION" ] && [ "$(printf '%s\n%s\n' "$BEFORE" "$VERSION" | sort -V | tail -1)" = "$BEFORE" ]; then
  stop "설치된 앱보다 낮은 판입니다. 되돌리는 것이면 --version $VERSION 을 붙이세요"
fi

same_signature() {
  codesign --verify --deep --strict "$APP" 2>/dev/null && [ "$(team "$APP")" = "$TEAM" ] \
    && [ "$(requirement "$APP")" = "$REQUIREMENT" ] && [ "$(rights "$APP")" = "$RIGHTS" ]
}
if same_signature; then
  echo "이미 설치된 앱과 같은 조건으로 서명돼 있습니다"
else
  ID=${SIGN_IDENTITY:-$(security find-identity -v -p codesigning | grep -o '"Developer ID Application:[^"]*"' | tr -d '"' | grep -F "($TEAM)" | head -1)}
  [ -n "$ID" ] || stop "설치된 앱과 같은 팀의 Developer ID Application 인증서가 없습니다"
  show "서명(설치된 앱과 같은 팀의 Developer ID): $DAEMON(권한은 설치된 앱의 것) → Contents/MacOS/IAMCEO → 앱 전체"
  if [ "$DRY" = 0 ]; then
    ENT=$(mktemp "${TMPDIR:-/tmp}/iamceo-ent.XXXXXX") || stop "임시 파일을 만들지 못했습니다"
    trap 'rm -f "$ENT"' EXIT
    printf '%s' "$RIGHTS" > "$ENT"
    sign() { codesign --force --sign "$ID" --options runtime --timestamp "$@" 2>&1 | tail -1 | cut -c1-120; }
    sign --entitlements "$ENT" "$APP/$DAEMON"; sign "$APP/Contents/MacOS/IAMCEO"; sign "$APP"
  fi
  show "확인: 서명이 온전하고, 서명 조건과 서버 권한이 설치된 앱과 같은지. 다르면 설치하지 않음"
  [ "$DRY" = 1 ] || same_signature || stop "서명 확인 실패: 설치된 앱과 서명 조건이 다릅니다. 설치된 앱은 그대로입니다"
fi
show "확인: 앱에 든 서버가 실행되고 판이 $VERSION 인지"
if [ "$DRY" = 0 ]; then
  SERVER_VERSION=$("$APP/$DAEMON" version) || stop "앱에 든 서버가 실행되지 않습니다"
  [ "$SERVER_VERSION" = "$VERSION" ] || stop "앱에 든 서버의 판이 다릅니다: $SERVER_VERSION"
fi

running() { for p in $(pgrep -x IAMCEO); do case "$(ps -o command= -p "$p")" in "$TARGET"/*) echo "$p"; return ;; esac; done; }
PID=$(running)
if [ -n "$PID" ]; then
  show "앱 끄기(pid $PID): 스스로 닫히기를 15초까지 기다림. 안 꺼지면 중단"
  if [ "$DRY" = 0 ]; then
    osascript -e "tell application id \"$BUNDLE\" to quit" 2>&1 | head -1
    for _ in $(seq 1 30); do kill -0 "$PID" 2>/dev/null || break; pause .5; done
    if kill -0 "$PID" 2>/dev/null; then stop "앱이 꺼지지 않습니다. 설치된 앱은 그대로입니다"; fi
  fi
fi
DATA=${IAMCEO_HOME:-$HOME/.iamceo}
BK="$DATA/backups/app-pre-$VERSION-$(date +%Y%m%d-%H%M%S)"
# 복사와 서명 확인을 옆 이름으로 먼저 끝낸다: 복사하다 끊겨도 설치된 앱은 그대로다. 바꾸는 동안은 이름만 두 번 바뀐다.
NEXT="${TARGET%.app}.new-$$.app"
show "새 앱을 $NEXT 로 복사해 서명을 확인한 뒤, 앞 앱을 $BK/ 로 옮기고 $TARGET 로 이름 바꾸기"
if [ "$DRY" = 0 ]; then
  if ! ditto "$APP" "$NEXT" || ! codesign --verify --deep --strict "$NEXT"; then rm -rf "$NEXT"; stop "새 앱을 복사하지 못했습니다. 설치된 앱은 그대로입니다"; fi
  mkdir -p "$BK" && mv "$TARGET" "$BK/IAMCEO.app" || { rm -rf "$NEXT"; stop "앞 앱을 옮기지 못했습니다"; }
  if ! mv "$NEXT" "$TARGET"; then
    mv "$BK/IAMCEO.app" "$TARGET" && stop "새 앱을 넣지 못해 앞 앱을 제자리에 돌려놓았습니다. 새 앱: $NEXT"
    stop "새 앱을 넣지 못했습니다. 앞 앱: $BK/IAMCEO.app"
  fi
fi
show "앱 열고 15초 뒤 확인: 떠 있는지, 서버 연결, 키체인 창, 새 충돌 기록"
if [ "$DRY" = 0 ]; then
  STAMP=$(date '+%Y-%m-%d %H:%M:%S')
  open -g "$TARGET"; pause 15
  PID=$(running); [ -n "$PID" ] || stop "앱이 떠 있지 않습니다. 앞 앱: $BK/IAMCEO.app"
  ps -o pid,etime,command -p "$PID"
  echo "열린 연결 $(lsof -nP -a -p "$PID" -iTCP -sTCP:ESTABLISHED 2>/dev/null | grep -c ESTABLISHED)개, 판 $(info "$TARGET" CFBundleShortVersionString), 앞 앱 $BK/IAMCEO.app"
  grep -a "앱 접속: macos" "$DATA/logs/server.log" 2>/dev/null | tail -1 | cut -c1-200
  if pgrep -x SecurityAgent >/dev/null; then echo "주의: macOS 암호·키체인 창이 떠 있습니다. 화면을 확인하세요"; fi
  CRASHES=$(find "$HOME/Library/Logs/DiagnosticReports" -newermt "$STAMP" 2>/dev/null | grep -i iamceo)
  [ -z "$CRASHES" ] || stop "새 충돌 기록이 있습니다: $CRASHES"
fi
