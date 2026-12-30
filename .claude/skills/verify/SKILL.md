---
name: verify
description: IAMCEO의 서버·Mac 앱·iPhone 앱을 고친 뒤 실제로 되는지 눈으로 확인하는 순서. 시험 서버 띄우기, 프로젝트 바꾸기, 대화, 보내기, 결재, 자료 열기, 끌어다 놓기, 충돌 기록. 고친 것을 끝났다고 보고하기 전, 설치·배포하기 전에 쓴다.
---

# 확인 순서

자동 시험이 통과해도 화면은 틀릴 수 있다. 고친 곳과 아래 흐름을 실제로 돌려 보고, 돌리지 못한 것은 보고에 못 했다고 적는다. 모든 명령은 저장소 맨 위 폴더에서 친다.
0.4.0 기능마다 볼 것은 명세의 5-1 확인표에 있다(`SPEC-0.4.0.md`, 개발 Mac의 `.pumasi/v040/`에만 있고 git에는 없다). 여기에는 어느 기능에나 쓰는 순서만 적는다.

## 지킬 것

- 쓰고 있는 서버(7878 포트), 그 데이터 폴더(`~/.iamceo`), 실행 엔진, 설치된 IAMCEO 앱으로 시험하지 않는다.
- 이 Mac을 쓰는 사람의 화면·마우스·소리를 건드리지 않는다. `open`, 화면 클릭, 시뮬레이터 창 띄우기를 하지 않는다.
- 시험하는 Mac 앱에 서버 주소나 접속 코드를 넣지 않는다. 설치된 앱과 같은 키체인 항목을 쓴다. Mac 앱은 샘플(`--demo`)로만 본다.
- `swift build`·`xcodebuild`·시뮬레이터는 이 Mac에서 한 번에 하나만, `nice`를 붙여 돌린다.
- 끝낼 때는 자기가 띄운 것만 끈다. 이름으로 끄지 않는다(`pkill`은 쓰고 있는 앱과 서버까지 끈다).

## 1. 서버만 빠르게

```sh
nice bun scripts/verify-server.ts --check
```

프로젝트 바꾸기, 보내기, 대화, 결재, 자료를 API로 한 번 돌린다. 몇 초 걸리고, 줄마다 `ok`가 나오고 종료 코드가 0이면 통과다.

## 2. 시험 서버 띄우기

```sh
mkdir -p .tmp && (bun scripts/verify-server.ts > .tmp/verify.log 2>&1 & echo $! > .tmp/verify.pid)
sleep 3; cat .tmp/verify.log
```

`READY http://127.0.0.1:<포트>`가 나오면 됐다. 접속 코드는 `code`이고 이 Mac 안에서만 열린다. 임시 폴더, 빈 DB, 가짜 팀장으로 돌아서 AI를 부르지 않고 알림도 보내지 않는다. 프로젝트는 '시험 하나'와 '시험 둘'이다.
서버 코드를 고쳤으면 껐다가 다시 띄운다. 끝나면 끈다(임시 폴더도 지워진다).

```sh
kill "$(cat .tmp/verify.pid)"
```

실제 데이터에서만 나는 문제는 DB **사본**으로 본다. 쓰고 있는 DB 파일을 바로 주지 않고, 백업 파일을 준다.

```sh
nice bun run smoke:db <DB 사본>                      # 모든 프로젝트를 읽어 보고 끝낸다
bun scripts/verify-server.ts --db <DB 사본>          # 띄워 둔다. 읽기만 되고 보내기는 막힌다. 첨부 파일은 열리지 않는다
```

## 3. API로 하나씩

```sh
B=$(sed -n 's/^READY \([^ ]*\).*/\1/p' .tmp/verify.log); H='Authorization: Bearer code'
curl -s -H "$H" $B/api/bootstrap | python3 -c 'import json,sys; [print(p["id"], p["name"]) for p in json.load(sys.stdin)["projects"]]'
P=<'시험 하나'의 id>
curl -s -X POST -H "$H" -H 'Content-Type: application/json' -d '{"text":"인사해 줘"}' $B/api/projects/$P/messages                 # 비서가 답한다
M=$(curl -s -X POST -H "$H" $B/api/projects/$P/conductor/start | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
curl -s -X POST -H "$H" -H 'Content-Type: application/json' -d "{\"text\":\"시험 결재 올려 줘\",\"targetMemberId\":\"$M\"}" $B/api/projects/$P/messages  # PM 에게 바로
curl -s -H "$H" "$B/api/projects/$P/messages/page"               # 대화. 보낸 메시지의 delivery 가 delivered
curl -s -H "$H" "$B/api/projects/$P/decisions?status=open"       # 열린 결재
curl -s -X POST -H "$H" -H 'Content-Type: application/json' -d '{"choice":"a"}' $B/api/decisions/<결재 id>/answer
curl -s -H "$H" "$B/api/sync?projectId=$P"                       # 앱이 프로젝트를 바꿀 때 받는 것(state.files 에 자료)
curl -s -H "$H" $B/api/files/<자료 id>
curl -s -H "$H" -F 'file=@README.md' "$B/api/uploads?project=$P" # 첨부. 받은 id 를 보낼 때 attachmentIds 에 넣는다
```

가짜 AI가 알아듣는 말은 셋이다: `인사해 줘`(답), `시험 결재 올려 줘`(결재 카드), `시험 자료 올려 줘`(자료). 대표의 글은 비서가 받는데, 비서에게는 결재와 자료 도구가 없다. 그 둘은 PM에게 바로 보낸다. 새 흐름이 필요하면 `scripts/verify-server.ts`의 `SCRIPT`에 더한다.

## 4. iPhone 앱을 시험 서버에 붙이기

1. 앱을 만든다. `nice bash scripts/check.sh ios`가 시험을 돌리고 시험용 앱을 남긴다(출시 앱과 번들 ID가 다르다).
2. 확인용 시뮬레이터를 창 없이 켜고 앱을 넣는다. 다른 일이 쓰는 기기를 쓰지 않는다.
   ```sh
   U=$(xcrun simctl create iamceo-verify 'iPhone 17 Pro'); xcrun simctl boot $U; xcrun simctl bootstatus $U
   xcrun simctl install $U .tmp/check/ios/derived/Build/Products/Debug-iphonesimulator/IAMCEO-iOS-TestHost.app
   ```
3. 연결 코드를 받아(5분 동안 한 번만 쓸 수 있다) 붙인다. `$B`와 `$H`는 3절과 같다.
   ```sh
   C=$(curl -s -X POST -H "$H" -H 'Content-Type: application/json' -d '{}' $B/api/pair/start | python3 -c 'import json,sys; print(json.load(sys.stdin)["code"])')
   xcrun simctl launch $U com.iamceo.native.ios.testhost --pair "iamceo://pair?c=$C&u=$B"
   xcrun simctl io $U screenshot .tmp/iphone.png
   ```
   서명하지 않은 앱이라 연결을 저장하지 못했다는 안내가 나올 수 있다. 연결은 그대로 되고, 앱을 다시 켜면 새 코드로 다시 붙인다.
4. 3절의 API로 메시지·결재·자료를 만들며 화면이 따라오는지 찍어 본다. 실제로 눌러야 하는 것은 XCUITest로 한다(본보기: `native/Tests/ApproveUI/`).
5. 끝나면 `xcrun simctl shutdown $U; xcrun simctl delete $U`

연결 없이 화면만 볼 때는 `--pair` 대신 `--demo --screen <home|chat|inbox|team|files> --open <id>`로 샘플을 연다. 시험용 앱은 문구 표가 없어 다듬기 전 한국어가 보인다.
아잉이의 움직임은 `--demo --secretary-preview --secretary-first --screen chat --show aing`에 `--aing <calm|writing|working|troubled|waiting|worried|sleepy>`(형편)나 `--aing-act <touched|happy|talk|pop>`(4초마다 한 번)를 붙여 녹화로 본다. `--show aing-open`은 끝까지 펼치기를, `--show aing-back`은 여는 중에 닫고 도로 열기를, `--show aing-tour`는 열기·고치는 화면·돌아오기를 이어서 하고, `--stage-cycle 12`는 열고 닫으며 `[STAGE]` 기록에 프레임 간격과 주 스레드가 쓴 시간을 남긴다.
비서 프로젝트의 '상태' 탭은 `--demo --tour --plain --screen home`에 `--limits one|three`를 붙여 AI가 하나일 때와 셋일 때를 본다. `--limit-times claude.five_hour,claude.seven_day`는 그 한도를 누른 모습(정확한 초기화 시각)으로 연다. 결재함의 할 일은 `--screen chat --show todos`, 아잉이 화면의 펼친 진척은 `--screen chat --show progress`이다. 묵은 한도의 'N분 전'은 `--limits-old 12`(첫 AI의 한도를 12분 전에 읽은 것으로)로 본다.
앱을 켤 때의 움직임과 시간은 `--launch-probe http://127.0.0.1:<시험 서버 포트> --launch-meter`로 본다. 저장된 연결로 켜진 것처럼 시작하고(키체인은 쓰지 않는다) `[LAUNCH]` 줄에 프로세스가 생긴 뒤의 밀리초를 적는다. 한 번 붙은 뒤 뒤로 보내면 마지막 상태가 남아, 다음부터는 그 화면으로 켜진다. `--no-intro`는 움직임 없이, `--no-warmup`은 미리 하는 일 없이, `--intro-length 1.5`는 누른 때부터 들어갈 때까지 가장 짧은 시간을 늘려 켠다. `-iamceo.launch.character aing_santa`는 물들 아잉이를 고른다(보통은 마지막으로 보던 아잉이다). 시스템 시작 화면(`LaunchScreen.storyboard`)에서 앱의 첫 프레임으로 넘어가는 곳은 녹화를 프레임으로 나눠 아잉이, 뒤의 빛과 별, IAMCEO 글자의 자리가 그대로인지 본다. 서명하지 않은 시험용 앱은 시뮬레이터가 시작 화면을 검게 띄우므로, 보기 전에 `codesign -f -s - <앱>`으로 임시 서명을 붙이고 지웠다 새로 넣는다.
사이트 로그인 카드는 `--demo --secretary-preview --secretary-first --screen chat --site-login <ready|new|code|unsure|…|all>`(`--site-login-others`를 더하면 '다른 방법'을 펼친 채로), 화면 보며 로그인은 `--site-login view --site-login-browser [--site-login-frame password|form|dialog|popup|insecure|elsewhere|ended]`이다. 갈래 목록은 `State/SampleSiteLogin.swift`에 있다.
GitHub 연결 카드는 같은 옵션에 `--site-login` 대신 `--github-connect <ready|code|checking|done|failed|expired|skipped>`를 준다. `ready`·`failed`·`expired`에서 단추를 누르면 코드, 확인하는 중, 연결됨으로 넘어간다. 견본의 코드와 계정은 지어낸 것이고 브라우저를 열지 않는다. 갈래 목록은 `State/SampleGitHubConnect.swift`에 있다.
사진 넘겨 보기는 `--demo --secretary-preview --secretary-first --photo-decision`에 `--screen inbox --open d-sec-photos`(결재), `--screen chat`(대화, GIF 포함), `--screen files --open f-sec-photos`(자료)를 붙여 연다. `--photo-missing`은 받지 못하는 사진을 한 장 더한다. 실제로 미는 시험은 `SIM=<UDID> bash native/Tests/ApproveUI/run.sh new ui PhotoUITests`이다.
요청 하나의 과정(진행 카드를 누르면 열리는 화면)은 `--demo --secretary-preview --secretary-first --screen chat --request-steps <working|open|blocked|done>`이다. 3초 뒤 iPhone은 시트, Mac은 비서 칸의 한 겹으로 열리고, `open`은 첫 묶음을 펼친 채로 보인다. 막힌 일의 '결재하기'·'로그인하기'는 `--unblock decision|site_login`을 더해 본다(목록은 `--show progress`, 과정은 `--request-steps blocked`).
비서의 긴 결과를 나눈 항목 카드는 `--demo --secretary-preview --secretary-first --screen chat --result-card`(`--result-card open`은 첫 항목 시트까지 연다), 새 글의 첫 줄이 보이는 알약은 같은 옵션에 `--unread-pill`이다. 알약은 대화를 위로 넘긴 뒤 새 글이 와야 보이니 사진은 5초쯤 뒤에 찍는다.
비서로 옮겨 온 사람의 첫 화면은 `--demo --arrival <intro|intro-rules|starting|needs-ai|needs-ai-offer|not-installed|many-ais|failed|missing|retry-fails|runner-off|legacy-pm|old-server> --screen chat`이다(다른 옵션 없이 그 상태의 프로젝트가 바로 열린다). `intro`는 안내 카드, `needs-ai`와 `failed`는 입력칸 위의 할 일 카드, `intro-rules`는 직접 고친 총괄 규칙 줄까지 붙은 가장 긴 안내 카드, `not-installed`와 `many-ais`는 설치되지 않은 때와 바꿀 AI가 둘인 때, `missing`은 비서로 바꾸지 못한 프로젝트, `retry-fails`는 거기서 '다시 시도'가 실패하는 때, `runner-off`는 실행을 꺼 둔 프로젝트(`--screen team`의 '비서와 PM 시작'), `old-server`는 새 앱이 옛 서버에 붙은 화면이다. 단추를 누르면 견본 서버가 비서를 띄우는 것까지 흉내 낸다. 프로젝트 설정의 '비서' 칸은 `--sheet rename --manage-mode settings`, 새 프로젝트 창은 `--sheet new-project`를 함께 준다. 갈래 목록은 `State/SampleArrival.swift`에 있다.

## 5. Mac 앱 화면

`nice bash scripts/check.sh swift`가 만든 앱을 샘플로 띄워 찍고 끝낸다. `--peek`은 창을 화면 왼쪽 밖에 두어 2pt만 남긴다. 유리 효과는 회색으로 찍히므로 배치와 글자만 본다.

```sh
mkdir -p .tmp/shots
.tmp/check/swift/build/debug/IAMCEO -NSApplicationCrashOnExceptions NO --demo --peek --screen chat --snapshot "$PWD/.tmp/shots" --snapshot-delay 5
```

`--screen`을 바꿔 다섯 화면을 모두 찍고, 고치기 전 화면과 `docs/DESIGN.md`의 기준에 견준다. 4절의 `--arrival`은 Mac에서도 같다. 그 밖의 샘플 옵션은 `native/Sources/IAMCEO/IAMCEOApp.swift`와 `Views/AppShell.swift`에 있다.

## 6. 흐름마다 볼 것

- **프로젝트 바꾸기**: 다른 프로젝트의 메시지가 섞이지 않는다. 돌아왔을 때 읽던 자리와 쓰던 글이 남아 있다. 여러 번 빠르게 바꿔도 마지막에 고른 것이 보인다.
- **대화**: 긴 글, 표, 코드가 잘리지 않는다. 새 메시지가 와도 읽던 자리가 움직이지 않는다. 첫 화면이 비어 보이지 않는다.
- **보내기**: 한 번만 들어가고, 전달 상태가 바뀐다. 서버를 끈 채 보내면 쓴 글이 남고 다시 보낼 수 있다.
- **결재**: 카드가 뜨고, 답하면 바로 닫히고, 다른 기기의 화면에서도 닫힌다. 같은 카드에 두 번 답할 수 없다.
- **자료 열기**: 문서, 표, HTML, 이미지를 하나씩 연다. 아주 긴 자료를 열고 스크롤해 멈춤이 없는지 본다.
- **끌어다 놓기**: `IAMCEO_REQUIRE_APPKIT_TESTS=1 nice bash scripts/check.sh swift`로 확인한다. Finder에서 끌어온 파일이 업로드되고 첨부 칩이 남는지 보는 시험(`MacAttachmentUploadTests`)이 건너뛰어지면 실패로 끝난다.

## 7. 충돌 기록

앱이 꺼졌거나 화면이 멈췄으면 고치기 전에 기록부터 본다. 설치된 앱도 이름이 IAMCEO이므로 시각과 프로세스 번호로 시험한 것인지 가린다.

```sh
ls -lt ~/Library/Logs/DiagnosticReports | grep IAMCEO | head
/usr/bin/log show --last 10m --style compact --predicate 'processID == <프로세스 번호>' | tail -50
```

확인을 마친 뒤에도 한 번 더 봐서 새 기록이 없는지 적는다. 기록에는 폴더 이름과 계정 이름이 들어 있으니 공개된 곳에 그대로 붙이지 않는다.

## 8. 실제 AI로 볼 때

가짜 팀장으로는 AI가 글을 어떻게 읽는지 알 수 없다. 지침이나 도구 설명을 고쳤으면 임시 폴더에서 실제 `claude`로 짧게 확인한다. `env -i`로 띄우지 않는다(`USER`가 없으면 로그인을 잘못 저장한다). 세션 안에서 띄울 때는 `env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID claude ...`처럼 그 변수만 뺀다.

## 마무리

시험 서버와 시뮬레이터를 끄고, 다 쓴 `.tmp/`는 휴지통으로 옮긴다. 보고에는 돌린 명령과 결과, 찍은 화면, 못 한 것을 적는다. 이번에 새로 만든 확인 방법은 이 파일의 맞는 절에 한두 줄로 더한다.
