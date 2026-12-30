# 릴리스 절차

Mac 앱과 iPhone 앱을 내보내는 순서를 한 장에 적었습니다. 스크립트가 해 주는 단계와 사람이 직접 해야 하는 단계를 구분해 두었습니다. 비밀 값(키 파일, 키 ID, 발급자 ID, 연락처)은 이 문서와 저장소 어디에도 적지 않습니다. 필요한 환경 변수의 이름만 적습니다. 팀 ID는 비밀이 아닙니다. 서명한 앱에 드러나는 공개 값이라 설치 스크립트(`install.sh`)의 서명 확인과 `native/project.yml`에 들어 있습니다. 다만 릴리스 도구와 이 문서에는 적지 않고 환경 변수로 받습니다.

## 한눈에 보기

| 단계 | Mac | iPhone | 누가 |
|---|---|---|---|
| 버전 올리기 | 같은 커밋 | 같은 커밋 | 사람 |
| 태그 만들고 올리기 | `git tag`, `git push` | 필요 없음 | 사람 |
| 초안 릴리스(라이선스 글만 붙음) | `release.yml` | 해당 없음 | 자동 |
| 빌드·서명·올리기 | `scripts/release-mac.ts` (공증한 DMG 안의 서버를 실제로 띄워 본 뒤에만 올림) | `scripts/release-ios.ts upload` | 스크립트 |
| 실제로 깔아서 확인 | DMG 설치 | TestFlight 설치 | 사람 |
| 공개 | `gh release edit` 또는 `--publish` | App Store Connect에서 버전 만들기 → `release-ios.ts submit` → 심사 → 출시 | 사람 + 스크립트 |
| 공개 뒤 | Homebrew tap: `--publish`가 git으로 함께 올림(실패하면 `--tap-only`) | README 링크 확인 | 스크립트 + 사람 |

두 스크립트 모두 **커밋된 내용만** 빌드합니다(`git archive`). 작업 폴더에만 있는 변경은 들어가지 않으니 먼저 커밋합니다.

## 1. 버전 올리기

버전의 기준은 `package.json` 하나입니다. 같은 숫자가 아래 세 곳에 더 적혀 있어서 함께 바꿉니다.

| 파일 | 위치 |
|---|---|
| `package.json` | `version` (기준) |
| `native/project.yml` | `MARKETING_VERSION` 두 곳 (공통 설정, iPhone 타깃) |
| `packaging/homebrew/Casks/iamceo.rb` | `version` |

한 곳이라도 다르면 `tests/w1-tooling-version.test.ts`가 실패합니다. 바꾼 뒤 바로 확인합니다.

실행 파일을 컴파일하는 Bun의 버전은 `.bun-version` 한 곳에 적습니다. CI(`ci.yml`, `release.yml`)는 이 파일로 Bun을 설치하고, `release-mac.ts`는 이 파일과 지금 Bun이 다르면 빌드하지 않습니다. 그래서 CI에서 시험한 Bun과 DMG 안 서버에 들어가는 Bun이 같습니다. Bun을 올릴 때는 이 파일만 바꾸고, 감독자 Mac의 Bun도 같은 버전으로 맞춥니다. 출시하기 전에 [Bun 보안 공지](https://github.com/oven-sh/bun/security/advisories)를 보고, 이 버전에 해당하는 것이 있으면 먼저 올립니다. 실행 파일에 든 Bun은 다시 만들어야 고쳐집니다.

```sh
bash scripts/check.sh server tests/w1-tooling-version.test.ts
```

실제 앱에 들어가는 버전은 빌드할 때 `package.json` 값으로 넣습니다. Mac은 `scripts/build-native.ts`가 빌드한 앱에 써넣고, iPhone은 `scripts/release-ios.ts`가 `xcodebuild`에 넘깁니다. 그래서 `native/Configuration`의 plist는 실제 버전을 담지 않습니다. iPhone plist는 빌드 설정(`$(MARKETING_VERSION)`, `$(CURRENT_PROJECT_VERSION)`)을 참조합니다. Mac plist의 버전 `1.0`은 자리만 채운 값이고, `build-native.ts`가 빌드한 앱에 실제 버전을 써넣습니다(빌드 번호 `1`은 그대로 둡니다). 저장소의 plist에서 이 숫자를 고칠 필요는 없습니다.

`native/Configuration/iOS-Info.plist`와 `macOS-Info.plist`는 XcodeGen이 `native/project.yml`에서 만드는 파일입니다. `project.yml`의 앱 정보(권한 문구 등)를 바꿨다면 `native` 폴더에서 `xcodegen generate`를 돌리고 바뀐 plist를 함께 커밋합니다. 어긋나면 같은 시험이 실패합니다.

## 2. Mac 릴리스

### 준비물

- Apple Silicon Mac, Xcode, XcodeGen, `gh`(GitHub 로그인 상태), `.bun-version`과 같은 버전의 Bun
- `--publish`로 Homebrew tap까지 올릴 때: tap 저장소에 `git push`할 수 있는 상태(HTTPS면 `gh auth setup-git` 한 번)
- 환경 변수

| 이름 | 내용 |
|---|---|
| `SIGN_IDENTITY` | 키체인에 있는 Developer ID Application 인증서 이름 전체 |
| `NOTARY_KEY_PATH` | 공증용 App Store Connect API 키 파일(.p8) 경로 |
| `NOTARY_KEY_ID` | 그 키의 ID |
| `NOTARY_ISSUER` | 발급자 ID |
| `TAP_GIT_NAME`, `TAP_GIT_EMAIL` | (선택) tap 커밋의 작성자. 주지 않으면 릴리스 커밋의 작성자를 씁니다. 주소는 GitHub noreply 주소(`…@users.noreply.github.com`)만 받습니다 |
| `TAP_REMOTE` | (선택) tap 저장소 주소. 기본은 `https://github.com/yehsung/homebrew-tap.git` |

### 순서

1. **(사람)** 버전을 올린 커밋을 출시 브랜치에서 먼저 검사하고, **통과한 그 커밋을 그대로 `main`으로 옮긴 뒤에** 태그를 만듭니다(순서와 명령은 §6 '합치기 전에 검사하기'). 태그를 먼저 올리면 같은 시험이 `ci`와 `release`에서 두 번 돌고, 실패했을 때 태그를 옮겨야 합니다. 통과했는지는 `bash scripts/ci-passed.sh`로 봅니다(지금 커밋에서 통과했으면 `true`). CI는 서버 시험(`server`), 알림 중계 시험(`relay`), 앱 시험(`native`), 앱 빌드(`apps`) 네 작업이고, 모두 통과해야 초록입니다(§6). 앱 시험과 앱 빌드는 릴리스를 빌드하는 것과 같은 Xcode 27.2로 돕니다(GitHub의 `xcode-27` 이미지). `native` 작업은 끝에 출시 앱 호환 검사(§5)도 돌립니다.
2. **(사람)** 태그를 만들어 올립니다.
   ```sh
   git tag v0.0.0 && git push origin v0.0.0
   ```
3. **(자동)** `.github/workflows/release.yml`이 태그의 커밋에서 `ci` 워크플로가 이미 통과했는지 먼저 봅니다(`ci` 작업, `scripts/ci-passed.sh`). 통과했으면 출시 앱 호환 검사와 서버 시험을 다시 돌리지 않습니다. 통과하지 않았거나, 아직 돌고 있거나, 확인하지 못했으면 출시 앱 호환 검사(`compat` 작업, §5)와 서버 시험을 여기서 모두 돌립니다. 그 밖의 단계(태그와 `package.json` 버전 대조, 타입 검사)는 늘 돌고, 끝나면 따로 도는 `draft` 작업이 `LICENSE`와 `THIRD-PARTY-NOTICES.md`만 붙인 **초안(draft)** 릴리스를 만듭니다. DMG와 `SHA256SUMS`는 5번에서 올라갑니다. 저장소에 쓰는 권한은 이 작업에만 있습니다. 초안은 "최신 릴리스"를 바꾸지 않습니다.
   - 명령줄 실행 파일(`iamceo-darwin-arm64`, `iamceo-darwin-x64`)은 0.4.0까지만 붙였습니다. `iamceo` 명령은 앱 안에 있고, Homebrew·설치 스크립트·`iamceo upgrade`는 모두 DMG만 받습니다. 이미 공개한 릴리스의 파일은 그대로 둡니다.
   - 워크플로가 실패하면 원인을 고친 뒤 `gh workflow run release.yml --ref v0.0.0`으로 다시 돌립니다.
4. **(스크립트)** 먼저 무엇을 할지 봅니다. 아무것도 만들거나 올리지 않습니다.
   ```sh
   bun scripts/release-mac.ts --ref v0.0.0 --dry-run --upload
   ```
5. **(스크립트)** 빌드, 서명, 공증, DMG 만들기, 초안에 올리기까지 한 번에 합니다.
   ```sh
   bun scripts/release-mac.ts --ref v0.0.0 --upload
   ```
   - 그 커밋의 CI(`ci` 또는 `release`)가 성공해 있어야 올립니다. `release`만 통과했으면 앱 시험·중계 시험·앱 빌드가 확인되지 않았다고 경고합니다. `--allow-untested`로 건너뛸 수 있지만, 실패 원인이 코드가 아니라는 것을 확인했을 때만 쓰고 릴리스 기록에 남깁니다.
   - 앱 시험(`check.sh swift`)을 빌드 전에 돌립니다. `--skip-tests`는 같은 조건에서만 씁니다.
   - 지금 Bun이 그 커밋의 `.bun-version`과 다르면 빌드하지 않습니다.
   - 공증·스테이플을 마친 DMG를 읽기 전용으로 마운트하고, 그 안의 서버(`IAMCEO.app/Contents/Resources/runtime/iamceo`)를 launchd가 띄우는 방식 그대로(감독 프로세스와 로그) 띄워 봅니다. 임시 홈, 포트 0, 가짜 CLI를 쓰고 실행 엔진은 없습니다. `/api/readiness`가 그 파일의 SHA-256을 build ID로, 릴리스 버전을 버전으로 알리고, 인증된 읽기가 되고, SIGTERM에 깨끗이 멈춰야 합니다. 하나라도 어긋나면 아무것도 올리지 않고 멈춥니다. 결과는 단계마다 한 줄씩 찍힙니다.
   - 결과물은 `dist/release/`에 남습니다: `IAMCEO-버전-arm64.dmg`, `SHA256SUMS`(DMG 한 줄), `iamceo.rb`.
6. **(사람)** 초안에 올라간 DMG를 받아 직접 깔아 봅니다. 기존 데이터 위에 올리기 전에는 DB 사본으로 먼저 띄워 봅니다.
   ```sh
   bun run smoke:db <iamceo.db 경로>
   ```
7. **(사람)** 공개합니다.
   ```sh
   gh release edit v0.0.0 --repo yehsung/IAMCEO --draft=false --latest
   ```
   확인을 이미 마쳤다면 5번에서 `--upload --publish`를 함께 줘도 됩니다. 한번 공개한 릴리스의 파일은 스크립트가 덮어쓰지 않습니다.
8. **(스크립트)** Homebrew tap에 cask를 올립니다. `--publish`는 공개한 뒤 이어서 tap 저장소를 받아 `Casks/iamceo.rb`를 `dist/release/iamceo.rb`(버전과 SHA-256이 채워진 파일)로 바꾸고, GitHub noreply 주소로 커밋해 `git push`합니다. 이미 같은 cask가 있으면 아무것도 올리지 않습니다.
   - GitHub contents API(`gh api … /contents/…`)로 올리지 않습니다. 작성자를 주지 않으면 계정의 실제 메일 주소가 공개 커밋에 찍힙니다.
   - 7번처럼 `gh release edit`로 직접 공개했거나 tap 단계만 실패했다면 그 단계만 다시 합니다. 릴리스가 공개 상태이고 `dist/release/iamceo.rb`의 SHA-256이 릴리스의 `SHA256SUMS`와 같아야 올립니다.
     ```sh
     bun scripts/release-mac.ts --ref v0.0.0 --tap-only --dry-run
     bun scripts/release-mac.ts --ref v0.0.0 --tap-only
     ```
   - 저장소 안의 `packaging/homebrew/Casks/iamceo.rb`는 틀이라서 그대로 올리면 안 됩니다. 스크립트가 만든 cask에는 틀의 머리 주석이 없습니다.
9. **(사람)** 공개 뒤 두 경로를 각각 확인합니다.
   ```sh
   brew upgrade --cask yehsung/tap/iamceo
   curl -fsSL https://raw.githubusercontent.com/yehsung/IAMCEO/main/install.sh | sh
   ```

### install.sh가 확인하는 것

`install.sh`는 `main` 브랜치의 파일을 그대로 받아 실행하므로, 고친 내용은 `main`에 올라간 순간부터 적용됩니다. 받은 DMG에 대해 다음을 차례로 확인하고, 하나라도 실패하면 설치를 멈추고 이전 앱을 그대로 둡니다.

1. `SHA256SUMS`와 체크섬이 같은지
2. 앱의 서명이 배포자의 Developer ID 인증서인지 (`codesign`, 스크립트 안의 `SIGN_REQUIREMENT`)
3. Apple 공증을 통과한 앱인지 (`spctl`)

**서명 인증서의 팀이나 Mac 앱의 번들 ID를 바꾸면 `install.sh`의 `SIGN_REQUIREMENT`도 같은 릴리스에서 함께 바꿔야 합니다.** 그렇지 않으면 새 버전 설치가 모두 거절됩니다. 번들 ID가 어긋나면 `tests/w1-tooling-install.test.ts`가 실패합니다.

## 3. iPhone 릴리스

iPhone 앱 안에는 위젯 확장(`IAMCEO-Widgets`, 번들 ID `com.yehsung.iamceo.widgets`)이 함께 들어갑니다(0.3.4부터). 버전과 빌드 번호는 앱과 같은 값이 저절로 들어갑니다. 처음 한 번은 이 번들 ID가 Apple 개발자 계정에 푸시 알림 권한과 함께 등록되어야 합니다. 스크립트의 `-allowProvisioningUpdates`가 묶는 단계에서 등록합니다. 올릴 때는 이 Mac의 `Apple Distribution` 인증서와 App Store 프로필 두 개(`IAMCEO AppStore`, `IAMCEO Widgets AppStore`)로 서명합니다. 없으면 스크립트가 빌드 전에 멈춥니다. 인증서를 새로 받거나 프로필이 만료되면 Apple 개발자 사이트나 App Store Connect API(`POST /v1/profiles`, `IOS_APP_STORE`)로 같은 이름의 프로필을 다시 만들어 Xcode의 프로필 폴더에 넣습니다.

알림 확장(`IAMCEO-Notify`, 번들 ID `com.yehsung.iamceo.notify`)도 함께 들어갑니다(0.3.4부터). 알림 제목에 프로젝트 이름을 붙이는 일만 합니다. 이 번들 ID 를 등록하고 App Store 프로필 `IAMCEO Notify AppStore` 를 이 Mac 에 넣어 두어야 합니다. 특별한 권한은 필요 없습니다. 프로젝트 이름은 앱과 이 확장만 보는 키체인 그룹(`….iamceo.names`)에 두고, 접속 코드가 든 그룹은 이 확장에 주지 않습니다. 스크립트가 올리기 전에 이것을 확인합니다.

### 준비물

- Mac, Xcode, XcodeGen, Bun
- Apple Developer Program의 최신 약관에 동의한 상태(동의가 밀려 있으면 올리기가 거절됩니다)
- App Store Connect API 키. 서명 프로파일을 자동으로 만들 수 있는 권한이 있어야 합니다.
- 환경 변수

| 이름 | 내용 | 쓰는 명령 |
|---|---|---|
| `ASC_KEY_PATH` | App Store Connect API 키 파일(.p8) 경로 | 전부 |
| `ASC_KEY_ID` | 그 키의 ID | 전부 |
| `ASC_ISSUER_ID` | 발급자 ID | 전부 |
| `APPLE_TEAM_ID` | Apple 개발자 팀 ID | `upload` |

스크립트는 이 값들을 화면에 찍지 않습니다. `--dry-run`은 키 파일을 읽지 않고 네트워크에도 연결하지 않습니다.

### 빌드 번호 규칙

빌드 번호는 올리는 시각의 **연월일시 10자리**입니다(예: 2026년 11월 10일 17시 → `2026111017`). 항상 커지므로 App Store Connect가 새 빌드로 받습니다. 같은 시간 안에 한 번 더 올려야 하면 `--build`로 더 큰 숫자를 직접 줍니다.

### 순서

1. **(사람)** 버전을 올린 커밋이 있는지 확인합니다. 올릴 커밋을 `--ref`로 고를 수 있고, 생략하면 `HEAD`입니다.
2. **(스크립트)** 먼저 무엇을 할지 봅니다.
   ```sh
   bun scripts/release-ios.ts upload --dry-run
   ```
3. **(스크립트)** 아카이브하고 올립니다. 끝나면 빌드 번호를 알려 줍니다.
   ```sh
   bun scripts/release-ios.ts upload
   ```
   - 아카이브에 들어간 버전과 빌드 번호가 기대와 다르면 올리지 않고 멈춥니다.
   - 올리기 전에 이 빌드의 dSYM을 `~/Library/Developer/Xcode/Archives/IAMCEO-dSYMs/<버전>-<빌드 번호>`에 옮겨 둡니다. 앱의 멈춤 기록과 iPhone의 충돌 기록을 읽을 때 쓰니 지우지 마세요.
4. **(사람)** Apple이 빌드를 처리할 때까지 기다립니다(보통 5~30분). TestFlight 앱으로 iPhone에 깔아 연결, 대화, 알림, 보내기를 직접 확인합니다. 출시된 이전 버전 앱이 새 서버와 계속 맞는지도 이때 봅니다.
5. **(사람)** App Store Connect에서 새 버전을 만듭니다. 스크립트는 이 단계를 대신하지 않습니다.
   - 버전 번호(`package.json`과 같게)
   - "이 버전의 새로운 기능" 문구
   - 화면이 바뀌었다면 스크린샷. 올리기는 스크립트로 할 수 있습니다.
     ```sh
     bun scripts/release-ios.ts screenshots --localization <현지화 ID> --display-type <종류> 1.png 2.png
     ```
     기존 스크린샷을 지우지 않고 뒤에 덧붙이므로, 바꿀 때는 App Store Connect에서 옛것을 먼저 지웁니다.
   - 심사 정보(연락처와 심사 메모). App Store Connect에 직접 적고 저장소에는 두지 않습니다.
   - 출시 방식(심사 통과 뒤 수동 출시 또는 자동 출시)
6. **(스크립트)** 심사에 제출합니다. 빌드 처리가 끝나기를 기다렸다가(30초 간격, 최대 45분) 그 버전에 붙이고 제출합니다.
   ```sh
   bun scripts/release-ios.ts submit --build 2026111017 --dry-run
   bun scripts/release-ios.ts submit --build 2026111017
   ```
   - 버전이 App Store Connect에 없으면 아무것도 바꾸지 않고 멈춥니다.
   - 빌드 처리가 실패했거나 같은 번호의 빌드가 둘이면 붙이지 않고 멈춥니다.
   - 이전에 제출하다 만 심사 건이 열려 있으면 Apple이 거절합니다. App Store Connect에서 그 건을 정리한 뒤 다시 돌립니다.
7. **(사람)** 심사 결과를 기다립니다. 반려되면 App Store Connect의 사유를 읽고 고친 뒤 3번부터 다시 합니다(빌드 번호는 새로 받습니다). 제출을 거두는 것도 App Store Connect에서 합니다.
8. **(사람)** 통과하면 출시합니다(수동 출시로 뒀다면 버튼을 누릅니다). 스토어에 새 버전이 보이는지, README의 App Store 링크가 맞는지 확인합니다.

### 그 밖의 App Store Connect 작업

스크립트에 없는 조회나 수정은 API를 직접 부를 수 있습니다. 응답을 그대로 보여 줍니다.

```sh
bun scripts/release-ios.ts api GET '/v1/apps?fields[apps]=bundleId'
```

앱을 처음 등록할 때만 하는 일(앱 정보, 개인정보 처리방침 주소, 연령 등급, 개인정보 수집 항목 답변, 은행·세금 정보)은 App Store Connect에서 사람이 합니다.

## 4. 두 플랫폼을 함께 낼 때

- iPhone 심사는 며칠 걸릴 수 있고, 사용자는 앱을 제때 올리지 않습니다. 서버(=Mac 앱에 들어 있는 것)는 출시된 이전 iPhone 앱과도 맞아야 합니다. 서버 응답에는 선택 항목을 더하기만 하고 기존 항목의 이름과 형식은 바꾸지 않습니다.
- 새 iPhone 앱이 새 서버 기능에 기대면, Mac 릴리스를 먼저 공개하고 iPhone 출시를 그 뒤에 합니다(수동 출시로 두면 순서를 맞추기 쉽습니다).

## 5. 출시된 앱과의 호환 확인

- `bash scripts/check.sh compat`(`bun run test:compat`)은 새 서버의 실제 응답을 출시된 앱(태그마다)의 해석 코드로 풀어 봅니다. `bash scripts/check.sh`(전체)에도 들어 있습니다. 출시 태그를 git에서 읽으므로 태그가 있는 저장소에서 돌립니다(태그가 없으면 건너뛰지 않고 실패합니다).
- CI는 `ci.yml`의 `native` 작업과 `release.yml`의 `compat` 작업에서 이 검사를 돌립니다. 둘 다 Xcode 27.2(`xcode-27` 이미지)를 쓰고, 태그를 받으려고 `actions/checkout`에 `fetch-depth: 0`을 줍니다. `release.yml`은 이 검사가 실패하면 초안을 만들지 않고, 같은 커밋의 `ci`가 이미 통과했으면 다시 돌리지 않습니다.
- 새 앱을 출시하면 그 태그를 `scripts/compat-decoders/releases.json`에 더합니다(그 태그에서 따로 빌드할 해석 코드 파일 목록과 함께). 지금 v0.2.2·v0.2.3·v0.2.4·v0.2.5·v0.2.6·v0.2.7·v0.2.8·v0.2.9·v0.2.10·v0.2.11·v0.2.12·v0.2.13·v0.3.3·v0.3.4·v0.4.0·v0.5.0이 들어 있습니다(v0.2.7~v0.2.12는 v0.2.6과 같은 파일·검사이고, v0.3.3과 v0.3.4는 v0.2.13의 검사에 요청판·비서 대화·작업본 모델 파일을, v0.4.0은 거기에 변경·항목 결재·예약·프로젝트 기능·지난 기록·사이트 로그인 모델 파일을, v0.5.0은 거기에 비서 AI 전환·브라우저 고르기·GitHub 연결·요청 과정 모델 파일을 더한 것입니다. 그 판들이 새로 읽는 칸만 따로 보는 검사는 아직 없습니다). 가장 새 출시 태그가 이 목록에 없으면 `tests/compat-decoders.test.ts`가 실패합니다. 지금 커밋에 붙었거나 그 뒤에 나온 태그는 세지 않으므로, 태그를 만든 다음 커밋에서 더하면 됩니다. iPhone과 Mac이 같은 태그로 나가면 해석 코드가 같아 한 항목입니다. 버전 머리글을 보내는 앱(0.2.4부터)은 `appHeaders`(그 앱이 보내는 값)를 적고, 그 판에서 새로 읽는 응답 칸이 있으면 `Harness.swift`에 `COMPAT_SINCE_<판>` 조건의 검사를 더해 `defines`에 앞 판의 조건과 함께 켭니다. 화면 코드와 섞인 파일은 해석부만 잘라 쓰고(`from`·`to`), 따로 빌드할 수 없는 판정 몇 줄을 옮겨 쓰면 `mirrored`(또는 빌드하지 않는 `mirrorOnly` 항목)로 그 줄이 태그 원문에 그대로 있는지 확인합니다. 검사는 매번 진짜 응답을 한 군데씩 망가뜨린 사본으로 자기가 실제로 잡는지도 봅니다(`run.ts`의 `MUTATIONS`, 그 판부터만 거는 것은 `since`).
- 0.2.6부터의 해석기는 모든 응답에서 대표 글의 답 상태(`reply`), 서버가 만든 글의 코드(`textCode`·`textParams`·`textLang`, 결재의 `optionTexts`·`closeReasonText`·`reopenNoteText`), 팀장 오류 줄의 코드(`lastErrorCode`)를 그 앱이 그대로 그리는지 봅니다. 새 서버가 글 코드를 더하면 그 코드를 모르는 출시 앱은 받은 문장(보고 언어)을 그대로 보이므로, 덤프에 그 글이 실리면 게이트가 `모르는 글 코드` 기록으로 멈춥니다. 그 앱에서 그렇게 보여도 되면 `scripts/compat-decoders/allow.json`에 판(`release`)과 이유를 적고, 아니면 서버가 그 앱에 맞게 보내도록 고칩니다.
- 앱은 모든 요청에 `X-IAMCEO-App-Version`, `X-IAMCEO-App-Build`, `X-IAMCEO-App-Platform`(macos|ios), `X-IAMCEO-Api-Level`을 붙입니다. 서버는 머리글을 보낸 앱에만 Bootstrap의 `server`(버전·API 단계)를 싣고, 실제로 맞지 않을 때만 `compat`을 싣습니다. 붙은 앱 목록은 `/api/readiness`의 `apps`에 보입니다.
- 서버와 앱이 서로 알아야 하는 것이 바뀌어 API 단계를 올릴 때는 `shared/types.ts`의 `API_LEVEL`(필요하면 `MIN_APP_API_LEVEL`)과 앱의 `AppVersion.apiLevel`을 함께 올립니다. `MIN_APP_API_LEVEL`을 올리면 그보다 낮은 앱에 '앱을 업데이트하세요'가 뜨므로, 출시된 앱이 실제로 깨질 때만 올립니다.

## 6. 시험과 CI

### 합치기 전에 검사하기

`main`에 올린 뒤에 실패를 알면 이미 모두가 받는 브랜치가 깨져 있습니다(`install.sh`도 `main`에서 받습니다). 그래서 출시 브랜치에서 먼저 검사하고, 통과한 커밋을 그대로 `main`으로 옮깁니다.

1. 브랜치를 올리고 검사를 돌립니다. 브랜치에 올리는 것만으로는 CI가 돌지 않습니다.
   ```sh
   BRANCH=release-0.0.0
   git push origin "$BRANCH"
   gh workflow run ci --ref "$BRANCH"
   gh run list --workflow ci --branch "$BRANCH" --commit "$(git rev-parse "$BRANCH")" --limit 1
   gh run watch <실행 번호> --exit-status
   ```
   목록이 비어 있으면 방금 부른 실행이 아직 오르지 않은 것입니다. 몇 초 뒤 다시 봅니다.
2. 실패하면 브랜치에서 고쳐 커밋하고 1번부터 다시 합니다.
3. 통과했으면 같은 커밋인지, `main`이 그 커밋의 조상인지 확인하고 옮깁니다.
   ```sh
   SHA=$(git rev-parse "$BRANCH")
   bash scripts/ci-passed.sh "$SHA" && git fetch origin && git merge-base --is-ancestor origin/main "$SHA" && git push origin "$SHA:refs/heads/main"
   ```
   - 병합 커밋을 만들지 않습니다. 병합 커밋이나 GitHub의 병합 버튼(squash·rebase 포함)은 커밋 번호를 바꾸므로 검사한 적 없는 커밋이 됩니다.
   - `main`이 그 사이 앞서 나갔으면 아무것도 올라가지 않습니다. 브랜치에 `origin/main`을 합치고 1번부터 다시 합니다. 강제로 올리지 않습니다.
4. `main`에 올리면 같은 커밋으로 CI가 한 번 더 돕니다. 이미 통과했으니 그 실행은 취소합니다. `ci-passed.sh`와 `release-mac.ts`는 그 커밋에서 통과한 실행이 하나라도 있으면 통과로 봅니다.
   ```sh
   gh run list --workflow ci --branch main --commit "$SHA"
   gh run cancel <실행 번호>
   ```

### 시험이 도는 방식

- CI(`.github/workflows/ci.yml`)는 `main`·`native-redesign`에 올릴 때와 그 두 가지로 가는 PR마다, 그리고 `gh workflow run ci --ref <브랜치>`로 부를 때 돕니다. 작업은 서버 시험(`server`), 알림 중계 시험(`relay`, `check.sh relay`: `relay/functions`의 타입 검사와 시험, Node 22, 이 작업만 Linux), 앱 시험(`native`, `check.sh swift`), 앱 빌드(`apps`, `check.sh build`: Mac·iPhone 앱을 서명 없이 컴파일) 넷이고, 모두 통과해야 초록입니다.
- `bash scripts/check.sh server`는 시험 파일마다 새 프로세스를 띄우고 한 번에 네 개씩 나란히 돌립니다(`scripts/run-test-files.ts`). 동시에 돌릴 수는 `IAMCEO_TEST_JOBS`로 바꿉니다(`1`이면 하나씩). 거의 기다리기만 하는 파일 몇 개(`WAITING` 목록)는 그 옆에서 두 개씩 따로 돕니다(`IAMCEO_TEST_WAIT_JOBS`로 바꿉니다. `IAMCEO_TEST_JOBS=1`이면 따로 청할 때만). 끝에는 오래 걸린 파일을 걸린 시간·CPU 시간과 함께 보여 줍니다. 파일 몇 개만 전체와 같은 방식으로 돌리려면 `IAMCEO_TEST_EACH=1 bash scripts/check.sh server <파일…>`입니다. 출력은 파일이 끝날 때 한 덩어리로 나오고, 응답 시간을 재는 파일 둘은 나머지가 끝난 뒤 혼자 돕니다. 실패한 파일은 마지막에 하나씩 새 프로세스에서 한 번 더 돌려 통과하면 FLAKY, 또 실패하면 FAILED로 알립니다(`IAMCEO_TEST_RETRY=0`이면 다시 돌리지 않습니다). 파일을 적으면 그 파일만 한 프로세스에서 돌립니다.
- `check.sh swift`와 `check.sh ios`는 빌드 폴더를 이 체크아웃의 `.tmp/check/`에 남겨 다음 실행에서 바뀐 것만 다시 컴파일합니다. git에는 들어가지 않고, 언제든 지워도 됩니다(체크아웃마다 따로 자리를 차지하므로 다 쓴 작업 폴더에서는 지웁니다). `IAMCEO_CHECK_CLEAN=1`을 주면 임시 폴더에서 처음부터 빌드하고 남기지 않습니다. CI와 `release-mac.ts`는 늘 새로 받은 소스에서 돌아 처음부터 빌드합니다.
- **iPhone 시험은 로컬에서만 돕니다.** `bash scripts/check.sh ios`가 같은 앱 시험(`native/Tests`)을 iPhone 시뮬레이터에서 돌립니다(`native/project.yml`의 `IAMCEO-iOS-Tests`). Mac에서만 되는 시험은 `#if os(macOS)` 안에 두고, iPhone 전용 경로(입력칸, 배경 복귀, 알림 탭)는 `IPhoneOnlyTests.swift`가 봅니다. `bash scripts/check.sh`(전체)에도 들어 있고, iPhone 시뮬레이터가 없는 Mac에서는 건너뛰었다고 알립니다.
  - 시뮬레이터는 이 Mac에 있는 것에서 고릅니다. `IAMCEO_IOS_SIMULATOR`(이름이나 UDID)를 주면 그것을, 아니면 이름이 `iPhone `으로 시작하는 기기 중 꺼져 있는 것(쓰는 중일 수 있는 켜진 기기는 뒤로)을 가장 새 iOS부터 고릅니다.
  - 부팅은 `xcodebuild`가 합니다. 이미 켜져 있던 시뮬레이터는 끄거나 지우지 않고, 이 단계가 켠 기기만 끝나면 끕니다. 도중에 Ctrl-C나 종료 신호로 끊겨도 `xcodebuild`를 멈추고 켠 기기를 끕니다.
  - 이 Mac에서 두 실행이 겹치면 뒤의 것이 기다립니다(고르기부터 끄기까지 이 Mac 전체의 잠금 `/tmp/iamceo-check-ios.lock`, `IAMCEO_IOS_LOCK`으로 바꿈, 기다리는 시간 `IAMCEO_IOS_LOCK_WAIT_S` 기본 3600초). 같은 기기를 고른 두 실행 중 먼저 끝난 쪽이 다른 쪽의 기기를 끄는 일을 막습니다. 강제로 끝난 실행이 남긴 잠금은 그 프로세스가 없으면 치웁니다.
  - 실패하면 실패한 시험의 이름과 함께 오류 줄(assert 문구와 `파일:줄`)을 보이고, 전체 기록 파일의 경로를 알립니다.
  - 시험을 품는 앱은 출시 앱과 소스가 같고 번들 ID만 다른 시험 전용 앱입니다. 시뮬레이터에 깔린 출시 앱의 저장된 연결이나 키체인을 건드리지 않습니다.
  - 실패한 시험만 한 번 더 돌려 통과하면 FLAKY로 남깁니다(`IAMCEO_TEST_RETRY=0`이면 다시 돌리지 않습니다).
  - CI에 넣지 않은 이유: CI의 `xcode-27` 이미지에 어떤 iPhone 시뮬레이터가 있는지 확인하지 못했습니다. 넣으려면 그 이미지에서 `xcrun simctl list devices available`을 먼저 확인하고, 로컬에서 세 번 연속 통과하는지 본 뒤 막는 작업으로 더합니다.

## 7. 감독자 Mac에 바로 올리기

릴리스를 내기 전에 이 Mac에서 도는 서버와 앱을 새 커밋으로 바꿀 때 씁니다. 다른 사용자는 쓰지 않습니다(`install.sh`와 `iamceo upgrade`를 씁니다). 두 스크립트 모두 `--dry-run`을 먼저 돌려 무엇을 할지 봅니다. `--dry-run`은 읽기만 합니다.

- **서버**: `bash scripts/deploy-live.sh <지금 커밋> <올릴 커밋> --dry-run`
  - launchd 서비스가 소스 폴더에서 돌 때만 씁니다. 라이브 폴더와 데이터 폴더, 포트는 서비스 설정(`~/Library/LaunchAgents/com.iamceo.server.plist`)에서 읽습니다.
  - 라이브 폴더에 커밋하지 않은 변경이 있거나, `main`이 아니거나, 적은 커밋과 다르거나, 앞으로만 합칠 수 없으면 아무것도 하지 않습니다.
  - DB와 서비스 설정, 앞 커밋 번호를 데이터 폴더의 `backups/pre-<커밋>-<시각>/`에 두고 백업을 검사한 뒤에만 합치고 서비스를 다시 시작합니다. 새 서버가 `/api/health`에서 올린 커밋의 판이라고 답할 때까지 기다리고 25초 뒤 다시 확인합니다. 답이 없거나 판이 다르면 실패로 끝납니다. 끝나면 응답, 새 오류 줄, 팀원 상태, 실행 엔진이 그대로인지 보이고 되돌리는 명령을 알려 줍니다. 스스로 되돌리지는 않습니다.
  - 0.5.0에서 0.4.0으로 되돌리면 다른 AI를 빌려 쓰던 비서는 그 AI로 계속 답합니다. 원래 AI로 바꾸려면 팀원 상세에서 직접 고릅니다. 사용 한도 카드에 0.5.0이 만든 `model:@…` 버튼(비서는 …로 답하기, 풀릴 때까지 기다리기)이 남아 있으면 누르지 말고 '이어가기'를 씁니다. 0.4.0은 이 버튼을 모릅니다. 다시 0.5.0으로 올리면 전환 기록을 보고 이어 갑니다.
  - 올릴 커밋은 브랜치 이름보다 검사를 마친 커밋 번호로 적습니다. `bun.lock`이 바뀐 커밋이면 멈추고 할 일을 알려 줍니다.
- **Mac 앱**: `bun run build:native`로 빌드한 뒤 `bash scripts/install-mac.sh <빌드한 IAMCEO.app> --dry-run`
  - 서명을 먼저 하고 설치합니다. 서명하지 않은 앱을 그대로 넣으면 macOS가 다른 앱으로 보고 키체인 창을 띄운 채 앱이 멈춥니다. 팀과 서버 실행 파일의 권한은 설치된 앱에서 읽고, 인증서는 `SIGN_IDENTITY`나 키체인에서 찾습니다. 서명 조건이 설치된 앱과 같을 때만 바꿉니다.
  - 앞 앱은 데이터 폴더의 `backups/app-pre-<판>-<시각>/`에 두고, 새 앱을 넣지 못하면 제자리로 돌려놓습니다. 새 앱은 옆에 먼저 복사해 서명을 확인한 뒤 이름만 바꿉니다. 설치된 앱보다 낮은 판은 `--version`을 적어야 넣습니다.

### 배포한 뒤에 셀 것

묻는 횟수를 줄이려고 고친 판이면, 배포하고 한 주 뒤에 그 앞 한 주와 견줍니다. 결재 카드만 세면 줄어든 결재가 승인 창으로 옮겨 갔을 때 알 수 없으므로 둘을 함께 셉니다. DB는 읽기 전용으로 엽니다.

```sh
sqlite3 -readonly -header -column ~/.iamceo/iamceo.db "SELECT date(created_at, 'localtime') AS 날짜, sum(tool_permission_json IS NULL) AS 결재, sum(tool_permission_json IS NOT NULL) AS 승인창 FROM decisions WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-14 days') GROUP BY 1 ORDER BY 1"
```

`승인창`은 앱의 결재함에 카드로 올라온 도구 승인 요청입니다. CLI 화면에만 뜬 승인 창은 여기에 들어가지 않습니다.
