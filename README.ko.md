<div align="center">

<img src="docs/assets/icon.png" width="96" alt="IAMCEO 아이콘" />

# IAMCEO

**AI 비서이자, 내 개발 조직.**

비서에게 말하면 AI 팀이 일을 나눠 하고, 결정할 것만 물어봅니다.

내 Mac에서 Claude Code·Codex·Gemini 세션 여러 개를 한 팀으로 돌리고,<br/>
iPhone과 Mac에서 지시하고 결재하는 앱입니다.

<img src="docs/assets/hero.jpg" alt="iPhone에서는 비서 아잉이와 대화하고, Mac에서는 비서와 팀을 함께 보는 IAMCEO 화면" />

[![최신 릴리스](https://img.shields.io/github/v/release/yehsung/IAMCEO?style=flat-square&color=8b5cf6&label=release)](https://github.com/yehsung/IAMCEO/releases/latest)
[![플랫폼](https://img.shields.io/badge/macOS%2014%2B%20%C2%B7%20iOS%2017%2B-1f1633?style=flat-square&logo=apple)](#설치)
[![라이선스](https://img.shields.io/badge/license-Sustainable%20Use%201.0-6d28d9?style=flat-square)](LICENSE)

[설치](#설치) · [빠른 시작](#빠른-시작) · [사용자 문서](docs/guide/README.md) · [용어](#용어) · [무엇이 다른가](#무엇이-다른가) · [어떻게 돌아가나](#어떻게-돌아가나) · [보안](docs/security.md) · [변경 기록](CHANGELOG.md) · [English](README.md)

</div>

## 왜 쓰나

AI를 여러 개 쓰면 터미널도 여러 개가 됩니다. 어느 창이 끝났고 어느 창이 승인을 기다리는지 계속 들여다보게 됩니다. IAMCEO에서는 비서에게 말하고, 정할 것에만 답합니다. 일을 나눠 맡기고 보고를 모으는 것은 PM이 합니다.

- **비서에게 말하면 됩니다** — 비서 아잉이가 요청을 정리해 PM에게 넘기고, PM이 맞는 팀장에게 나눠 맡깁니다. 끝난 일과 막힌 일은 아잉이가 대화로 알려 줍니다.
- **결정할 것만 옵니다** — 팀장의 질문과 승인 요청은 배경·선택지별 결과·추천이 붙은 카드로 결재함에 모입니다. 정할 것이 여러 개면 카드 한 장에서 골라 한 번에 보냅니다.
- **지난 일을 기억하고 찾아 줍니다** — "환불은 며칠까지로 정했지?"라고 물으면 그 프로젝트의 지난 대화·결재·보고·자료에서 찾아 근거와 함께 답합니다. 말투나 보고받는 방식도 기억해 둡니다.
- **개발 말고 다른 일도 맡깁니다** — 문의 정리, 자료 조사, 문서 작성도 같은 방식으로 맡기고, 반복되는 일은 말로 예약합니다.
- **터미널을 지켜보지 않아도 됩니다** — 누가 일하고 있고, 어떤 일이 끝났고, 누가 승인을 기다리는지 앱에서 한눈에 봅니다.
- **결과물은 앱에서 바로 엽니다** — 문서·표·이미지·영상·HTML 페이지가 자료에 모입니다.
- **자리를 떠도 이어집니다** — Mac이 깨어 있는 동안 팀은 계속 일하고, iPhone으로 지시하고 결재합니다.
- **기록과 설정은 내 Mac에 있습니다** — 대화·결재·자료는 내 Mac의 SQLite에 남고, 공식 CLI가 내 로그인과 설정으로 돕니다. → [무엇이 다른가](#무엇이-다른가)

**쓰던 AI 구독을 그대로 씁니다.** Claude Code, Codex, Gemini 중 하나만 로그인되어 있으면 됩니다. API 키를 따로 만들 필요가 없습니다.

## 설치

Mac과 iPhone 네이티브 앱으로 씁니다. iPad와 웹은 지원하지 않습니다.

```sh
brew install --cask yehsung/tap/iamceo
```

또는 `curl -fsSL https://raw.githubusercontent.com/yehsung/IAMCEO/main/install.sh | sh` · [릴리스에서 DMG 받기](https://github.com/yehsung/IAMCEO/releases/latest)

**필요한 것:** Apple Silicon Mac(macOS 14 이상), 그리고 설치하고 로그인한 AI 하나. [Claude Code](https://claude.com/claude-code), [Codex CLI](https://github.com/openai/codex), Gemini를 쓰는 [Antigravity CLI](https://antigravity.google/docs/getting-started) 중 하나면 됩니다. 본사와 PM은 이 Mac에서 쓸 수 있는 AI로 시작하고, 여럿이면 Claude Code를 먼저 씁니다. AI는 내 계정과 사용 한도로 실행되고, 내가 쓴 글과 일에 필요한 파일 내용은 고른 AI를 만든 회사로 전송됩니다. 새 프로젝트의 비서는 기본으로 Gemini(Antigravity CLI)를 쓰고, Gemini를 바로 쓸 수 없으면 PM과 같은 AI를 골라 둡니다. 프로젝트를 만들 때 고르고, 나중에도 바꿀 수 있습니다.

**시작하기 전에 알아 둘 것:** 비서와 PM, 팀장은 기본으로 승인 창에서 멈추지 않고 명령을 실행합니다(Claude Code는 `bypassPermissions` 방식, Codex는 승인과 샌드박스를 건너뛰는 방식, Antigravity CLI는 `--dangerously-skip-permissions`). 이 Mac에서 처음 시작할 때 세 가지 중 하나를 고릅니다. 묻지 않기(기본 선택), 위험할 때만 묻기, 매번 묻기입니다. 나중에 설정에서 바꿀 수 있습니다. 서버가 강제하는 것과 AI가 지침으로만 지키는 것은 [누가 결정하나](#누가-결정하나)에, 무엇을 믿고 무엇을 막는지는 [보안 설명서](docs/security.md)에 있습니다.

**비서 없이 쓰던 버전에서 업데이트하나요?** 0.4.0부터는 모든 프로젝트에서 비서와 일합니다. 기록과 하던 일은 그대로 이어지고, 비서는 그 프로젝트에서 쓰던 AI로 시작합니다. → [무엇이 달라지고 어떻게 되돌리나](docs/guide/upgrade-backup-uninstall.md#비서-없이-쓰던-버전에서-올릴-때)

## 빠른 시작

1. IAMCEO를 열고 **이 Mac에서 시작**을 누릅니다. 서버가 로그인 항목으로 등록되고 바로 연결됩니다.
2. **새 프로젝트**를 처음 누르면 AI가 명령을 실행하기 전에 물을지부터 고릅니다. 묻지 않기(기본 선택), 위험할 때만 묻기, 매번 묻기입니다.
3. 작업 폴더를 고릅니다(새 폴더를 만들거나 GitHub에서 가져올 수도 있습니다). 프로젝트마다 비서와 PM이 하나씩 생깁니다.
4. **비서가 쓸 AI**와 PM이 쓸 AI를 고릅니다. 둘 다 나중에 바꿀 수 있습니다.
5. 아잉이에게 원하는 일을 말합니다. 아잉이가 PM에게 넘기고, PM이 팀장에게 나눠 맡깁니다.
   > 나: 결제 실패 화면 문구에 고객센터 번호를 넣어 줘<br/>
   > 아잉이: 네, PM에게 맡겼어요.
6. 결정할 일은 **결재함**, 결과물은 **자료**에 모입니다. 내가 직접 할 일도 **결재함**의 결재 아래에 있습니다.

**iPhone:** Mac과 iPhone을 [Tailscale](https://tailscale.com)에 연결한 뒤 Mac 앱의 **iPhone 연결** QR을 찍습니다. iPhone 앱은 [App Store에서 받습니다](https://apps.apple.com/app/id6831782194). 쓰던 iPhone이 연결되지 않으면 Mac의 Tailscale이 켜져 있는지 확인해 주세요. 꺼져 있으면 Mac 앱이 알려 줍니다. → [iPhone 연결](docs/guide/iphone.md)

**막히면:** **설정 → AI 모델 → 실행 환경**에서 실행 엔진, Claude Code·Codex·Gemini 로그인, Tailscale, 자동 시작, 백업을 항목마다 점검하고 고치는 법을 알려 줍니다. 명령줄의 `iamceo doctor`도 같은 점검을 합니다. → [문제 해결](docs/guide/troubleshooting.md)

### 알림

- **Mac:** 됩니다. Mac 앱의 설정에서 **Mac 알림**을 켭니다.
- **iPhone:** App Store 앱에서 됩니다. 꺼져 있는 iPhone 앱을 깨울 수 있는 것은 Apple의 알림 서비스(APNs)뿐이고, App Store 앱의 알림 키는 개발자만 가집니다. 그래서 내 Mac에 따로 넣은 알림 키가 없으면, 서버가 알림을 한 건씩 개발자가 운영하는 **알림 중계**에 넘기고 중계가 Apple로 보냅니다. 중계는 푸시 토큰, 알림 종류(도구 승인이면 '지우기'·'올리기' 같은 정해진 분류, AI 도구의 새 버전 알림이면 도구 이름과 버전, 비서 AI가 바뀌었다는 알림이면 바뀜·돌아옴 같은 분류와 두 AI의 이름), 문구 언어, 무작위 ID, 유효 시각만 받고 대화 내용이나 명령·파일 이름은 받지 않으며, 받은 값을 저장하지 않습니다 → [개인정보 처리방침](PRIVACY.md), 중계 코드와 운영 방법 → [relay/README.md](relay/README.md). Mac은 iPhone에서 알림을 켠 뒤에야 중계에 처음 접속합니다. 중계를 끄려면 `~/.iamceo/config.json`에 `"pushRelay": false`를 넣고 서버를 다시 시작합니다(그러면 App Store 앱은 iPhone 알림을 받지 못합니다). 직접 빌드한 앱은 자신의 키로 보낼 수 있고, 키가 있는 Mac은 중계를 쓰지 않습니다 → [네이티브 안내](native/README.md#iphone-apns-and-signing)
- **위젯:** iPhone 잠금 화면과 홈 화면에서 Mac 상태, 지금 하는 일, AI 한도를 봅니다 → [위젯](docs/guide/iphone.md#위젯과-잠금화면034부터)
- **알림 중계는 개발자가 운영하는 서비스입니다.** 상시 가동을 보장하지 않으며, 한도(지금은 iPhone 한 대에 하루 200건, Mac 한 대에 하루 300건)는 바뀔 수 있습니다. 바꾸거나 멈출 때는 GitHub에 미리 알립니다. 알림은 알려 주는 것일 뿐이고, 기록의 원본은 결재함과 대화입니다.

### 사용자 문서

| 문서 | 내용 |
|---|---|
| [시작하기](docs/guide/getting-started.md) | 준비물 점검표, 설치, 첫 프로젝트, 보고 언어, 명령줄 도구 |
| [문제 해결](docs/guide/troubleshooting.md) | 실행 환경 점검, 자주 막히는 곳, 진단 파일, 역할 지침 고치기 |
| [iPhone 연결](docs/guide/iphone.md) | Tailscale·MagicDNS, 연결 QR, 알림의 조건 |
| [업그레이드·백업·제거](docs/guide/upgrade-backup-uninstall.md) | 새 버전과 되돌리기, 백업과 새 Mac, 보존 기한, 프로젝트 내보내기·삭제, 완전히 멈추기 |
| [보안 설명서](docs/security.md) | 무엇을 믿고, 막고, 막지 못하는지 |

### 제거

앱만 휴지통에 버리면 이미 떠 있는 서버와 AI 세션이 남을 수 있습니다. 먼저 IAMCEO를 완전히 멈춘 뒤 앱을 지웁니다.

1. Mac 앱의 **설정 → 연결** 맨 아래 **이 Mac에서 완전히 멈추기**를 누르거나, 터미널에서 `/Applications/IAMCEO.app/Contents/Resources/runtime/iamceo uninstall`을 실행합니다. 팀장을 모두 재우고, 로그인 항목을 해제하고, 실행 엔진을 끕니다. 데이터(`~/.iamceo`)는 남습니다. 데이터까지 지우려면 `uninstall --purge`를 씁니다(그 안의 백업도 함께 지워지고, 되돌릴 수 없습니다).
2. 앱을 지웁니다. Homebrew로 설치했다면 `brew uninstall --cask iamceo`, 아니면 응용 프로그램 폴더의 IAMCEO를 휴지통으로 옮깁니다. `brew uninstall --zap --cask iamceo`는 1번의 멈추기와 데이터 삭제까지 한 번에 합니다.

자세한 순서는 [업그레이드·백업·제거](docs/guide/upgrade-backup-uninstall.md#이-mac에서-완전히-멈추기제거)에 있습니다.

## 용어

| 이름 | 설명 |
|---|---|
| 비서(아잉이) | 대표(사용자)와 대화하는 상대. 프로젝트마다 하나씩 있습니다. 요청을 PM에게 넘기고 소식을 전합니다. 파일 읽기와 명령 실행은 맡지 않습니다(지침으로 약속). |
| PM | 프로젝트마다 하나. 일을 나눠 팀장에게 맡기고 보고를 종합합니다. 0.3.4까지 비서 없는 프로젝트에서는 '총괄'이라고 불렀습니다. |
| 팀장 | 실제로 일하는 세션. 프로젝트에 여럿이고, 일의 종류마다 하나씩 둡니다. |
| 서브에이전트 | 팀장이 자기 CLI 안에서 부리는 도우미. 맡은 일의 한 조각을 하고 팀장에게만 보고합니다. |
| 결재함 | 질문과 승인 요청이 대표의 답을 기다리는 곳. |
| 본사 | 어느 프로젝트에도 속하지 않는 기본 공간. 여기서도 아잉이와 대화합니다. 새 프로젝트를 만들어 주고 한 번짜리 일을 처리합니다. 팀장이 없고, 작업 폴더는 내 홈 폴더이며, 보관할 수 없습니다. |

## 화면

<table>
<tr>
<td width="25%" align="center"><img src="docs/assets/iphone-chat.jpg" alt="iPhone에서 비서 아잉이와 나눈 대화" /><br/><b>아잉이</b> — 말하면 맡기고, 끝나면 알려 줍니다</td>
<td width="25%" align="center"><img src="docs/assets/iphone-aing.jpg" alt="아잉이를 눌러 크게 연 iPhone 화면" /><br/><b>지금 일</b> — 위의 아잉이를 누르면 열립니다</td>
<td width="25%" align="center"><img src="docs/assets/iphone-inbox.jpg" alt="iPhone 결재함" /><br/><b>결재함</b> — 추천과 이유를 보고 고릅니다</td>
<td width="25%" align="center"><img src="docs/assets/iphone-status.jpg" alt="iPhone 상태 화면" /><br/><b>상태</b> — AI 사용 한도, Mac 상태</td>
</tr>
</table>
<table>
<tr>
<td width="33%"><img src="docs/assets/mac-chat.jpg" alt="Mac 대화 화면" /><br/><b>Mac 대화</b> — 가운데는 비서와의 대화, 오른쪽은 지금 일과 예약을 보는 아잉이 칸</td>
<td width="33%"><img src="docs/assets/mac-inbox.jpg" alt="Mac 결재함" /><br/><b>Mac 결재함</b> — 결정할 카드와 지난 결재</td>
<td width="33%"><img src="docs/assets/mac-team.jpg" alt="Mac 팀 화면" /><br/><b>Mac 팀</b> — 일하는 중·쉬는 중·승인 대기 중·잠듦</td>
</tr>
</table>

iPhone은 아잉이·결재함·팀·자료·상태 다섯 탭입니다. Mac은 왼쪽에 프로젝트, 가운데에 아잉이와의 대화가 있고, 오른쪽에는 아잉이·결재함·팀·자료·상태 가운데 하나를 엽니다(⌘1~5). ⌘6을 누르면 입력창으로 갑니다. 보관한 프로젝트와 0.3.4 이하 서버의 비서 없는 프로젝트는 홈·결재함·팀·대화·자료로 나뉜 예전 화면으로 보입니다.

### 필요할 때 쓰는 기능

- **예약** — 비서에게 "매일 아침 9시에 문의를 정리해 줘"처럼 말하면 그 시각에 일을 시작합니다. Mac이 깨어 있어야 합니다.
- **아침 브리핑** — 알릴 것이 있는 날에만 밤사이 끝난 일과 기다리는 결재를 비서가 모아 줍니다.
- **대표님에 대한 기억** — 말투와 보고받는 방식을 12개까지 적어 두고 모든 프로젝트의 비서가 함께 씁니다. 직접 보고, 고치고, 지우고, 끌 수 있습니다.
- **바뀐 파일** — git 저장소에서 팀장이 바꾼 내용을 보고, 줄마다 의견을 남겨 돌려보냅니다.
- **되돌리기 지점** — git 저장소에서 팀장이 바꾼 파일을 지난 지시 전으로 되돌립니다. 5MB가 넘는 파일과 커밋 기록은 되돌리지 않습니다.
- **비서 AI 자동 전환** — 비서가 쓰는 AI의 사용 한도가 차면 다른 AI가 이어서 답하고, 한도가 풀리면 돌아옵니다. 동의한 뒤에만 바꾸며, 그동안 대화는 그 AI의 회사로 갑니다.
- **진행 카드** — 대화의 진행 카드를 누르면 누가 지금 무엇을 하는지, 맡긴 때부터 끝날 때까지의 단계를 봅니다.
- **사이트 로그인** — 로그인이 필요한 웹 작업이면 대화에 로그인 카드가 뜹니다. 비밀번호는 내 Mac의 브라우저에만 넣고 IAMCEO는 저장하지 않습니다. 전용 브라우저(약 200MB)는 처음 쓸 때 구글에서 받습니다.
- **GitHub 연결** — 켠 프로젝트에서 카드를 눌러 브랜치나 PR을 올리고, 이슈를 팀에 맡깁니다. 이 Mac의 `gh` 로그인을 쓰고, 로그인되어 있지 않으면 대화에 뜨는 카드에서 연결합니다.
- **미리 보기** — 팀이 켜 둔 개발 화면을 Mac 앱에서 열고, 고칠 곳을 화면에 표시해 의견을 보냅니다.
- **추천안으로 먼저 시작** — git 프로젝트에서 켜 두면, 자기 작업 폴더에서 일하는 Claude나 Gemini 팀장이 답이 늦을 때 되돌릴 수 있는 일만 추천안대로 먼저 해 둡니다. 답하기 전에는 합치지 않습니다.
- **일하는 중에도 메시지 전하기** — Claude 팀장이 하던 작업 하나를 끝내면 다음 보고를 기다리지 않고 메시지를 읽습니다.

## 무엇이 다른가

코드가 실제로 하는 것만 적습니다.

- **결정이 대화에 묻히지 않습니다.** 팀의 질문과 승인 요청은 결재함의 카드가 됩니다(비서가 요청을 확인하려고 되묻는 짧은 질문은 대화에 빠른 답변 버튼으로 나옵니다). PM이 대표의 말을 팀장에게 옮기면, 서버가 그 인용을 대표가 실제로 쓴 글과 대조해, 확인한 원문인지 확인하지 못한 인용인지 표시합니다.
- **전달을 짐작하지 않고 확인합니다.** 대표의 말을 CLI에 넣은 뒤, CLI가 스스로 남기는 세션 기록에서 그 말을 찾습니다. 알 수 없으면 같은 말을 다시 넣지 않습니다. 인터넷이 끊기거나 사용 한도에 걸리면 풀린 뒤에 이어서 보냅니다.
- **기록이 내게 남습니다.** 대화·결재·자료는 내 Mac의 SQLite에 남고, AI 계정을 바꿔도 그대로입니다.
- **해 둔 설정을 그대로 이어 씁니다.** IAMCEO는 공식 `claude`·`codex`·`agy`(Antigravity CLI) 프로그램을 내 프로젝트 폴더에서, 내 사용자 계정과 평소의 설정 폴더 그대로 실행합니다. CLI 설정 파일은 수정하지 않고, 아래에 적은 항목만 IAMCEO 세션에서 다르게 적용합니다. 나머지는 CLI가 평소에 읽던 그대로입니다.
  - 로그인과 구독
  - 사용자 설정과 프로젝트 설정(`~/.claude/settings.json`, 프로젝트의 `.claude/` 폴더, `~/.codex/config.toml`). 훅도 포함입니다.
  - 설정 파일에 적어 둔 MCP 서버. IAMCEO는 세션에 자체 MCP 서버 하나를 더합니다.
  - 스킬, 직접 만든 명령, MCP 서버를 띄우지 않는 플러그인
  - `CLAUDE.md`와 `AGENTS.md`. IAMCEO의 역할 지침은 이 파일들과 함께 전달될 뿐 대체하지 않습니다.

  다만 터미널의 셸 환경은 넘어가지 않습니다. 서버는 로그인 항목으로 떠서, 셸 설정 파일(`~/.zshrc` 등)에서 정한 환경 변수와 PATH를 받지 않습니다. CLI는 그 서버의 환경으로 실행됩니다. 그래서 환경 변수에 의존하는 설정(`${GITHUB_TOKEN}`처럼 변수를 참조하는 MCP 서버, `ANTHROPIC_API_KEY`로 하는 로그인)과 특정 PATH에 의존하는 도구(pyenv·mise·cargo로 설치한 `uvx`·`node`를 부르는 MCP 서버나 훅)는 터미널에서는 되어도 여기서는 실패할 수 있습니다. 그런 값은 CLI 설정 파일의 `env`에 적고, 명령은 절대 경로로 적어 주세요. **설정 → AI 모델 → 실행 환경**을 펼치면 **터미널에서만 되는 도구** 항목에서 도구를 골라 그 폴더를 서버 PATH 끝에 추가할 수 있습니다(서버를 다시 시작하면 적용되며, 기존에 찾던 명령은 그대로 유지됩니다).

  IAMCEO가 자기 세션을 켤 때마다 따로 정하는 것은 다음과 같습니다.
  - claude.ai 커넥터와 MCP 서버를 띄우는 플러그인은 처음에 끕니다. 쓰는 토큰을 줄이려는 것이며, 프로젝트 설정의 **AI 팀에 연결하는 개인 도구**에서 켭니다.
  - IAMCEO에서 고른 권한 방식. IAMCEO 자신의 도구는 묻지 않고 쓰게 허용합니다.
  - 모델과 추론 강도(effort). IAMCEO에서 골랐을 때만 넘기고, 고르지 않았으면 CLI 기본값을 씁니다.
  - Claude Code: 컨텍스트 사용량을 읽으려고 상태줄을 한 겹 감쌉니다(내 상태줄 명령은 그대로 실행됩니다). 입력창의 추천 문구는 끕니다. 자동 압축을 시작하는 크기와 명령 출력 길이의 상한을 정하고, 기본 스킬 일부는 이름만 싣습니다.
  - Claude Code: 세션 시작, 입력 접수, 턴 끝, 오류 종류, 압축을 CLI가 직접 `~/.iamceo/run/events`에 한 줄씩 남기는 훅을 이 세션에만 더합니다. 글 본문은 남기지 않습니다. 도구 승인 창을 결재함 카드로 올리는 훅도 더하고, 켜 둔 기능에 따라 git 실수 막기 같은 훅이 붙습니다. 내 훅은 그대로 둡니다.
  - Codex: 멀티 에이전트 기능을 켜고, 시작할 때의 업데이트 확인을 끕니다. 역할 지침은 `developer_instructions`로 넘기므로, 이 세션에서는 `config.toml`에 적어 둔 같은 항목을 덮어씁니다.
  - Gemini(Antigravity CLI): 역할 지침, IAMCEO 도구 연결, 이벤트 기록 훅을 `~/.iamceo/run` 안의 세션 전용 폴더에 두고 `--add-dir`로 넘깁니다. 컨텍스트 사용량과 대화 ID를 읽으려고 이 세션의 상태줄을 IAMCEO 것으로 바꾸고(내 상태줄 명령은 이 세션에서 보이지 않습니다), 팁과 설문을 끕니다. `~/.gemini`의 설정과 프로젝트 폴더에는 아무것도 쓰지 않습니다.

**하지 않는 것**

- **작업 폴더를 나눠도 완전한 격리는 아닙니다.** git 프로젝트면 설정 없이 팀장마다 프로젝트 안 `.worktrees/<이름>`에 작업 폴더를 따로 주고, 다 쓴 폴더는 치웁니다. 위험한 git 명령과 원본 작업 폴더의 파일 쓰기를 막는 장치도 함께 걸리지만, 완전히 막아 주지는 않습니다. git 저장소가 아니거나 서브모듈이 있거나 디스크가 모자라면 프로젝트 폴더를 함께 쓰고 이유를 알려 줍니다. 기존 팀장은 파일을 고칠 일이 생기면 그때 작업 폴더를 받습니다 → [보안 설명서](docs/security.md)
- **위험하거나 큰 변경은 물어본 뒤 병합합니다.** 끝난 작은 일은 묻지 않고 프로젝트에 합친 뒤 알려 줍니다. 지운 파일, DB 구조, 환경이나 배포 설정, 민감한 정보, 큰 파일이 들어 있거나 변경이 크면 먼저 카드로 묻고, 카드에 적힌 브랜치에 합칩니다. 충돌이 나면 자동으로 해결하지 않고 충돌한 파일 목록을 알려 줍니다. 합치면서 push하지는 않습니다.
- **자체 샌드박스가 없습니다.** 에이전트는 내 macOS 사용자로, 내가 고른 권한 방식으로 돕니다 → [보안 설명서](docs/security.md)

## 어떻게 돌아가나

**이미 잘 만들어진 것은 그대로 쓰고, 없던 부분만 직접 만들었습니다.** AI 모델도, 터미널도, AI와 주고받는 규약도 새로 만들지 않았습니다. IAMCEO가 만든 것은 비서·PM·팀장의 역할, 결재함, 전달 확인, 자료와 두 앱입니다.

```mermaid
flowchart LR
    APP["Mac · iPhone 앱<br/>(SwiftUI)"] -- "REST · WebSocket<br/>Tailscale" --> D["IAMCEO 서버<br/>전달 대기열 · 결재 · 자료"]
    D --- DB[("SQLite")]
    D -- "터미널 잡기" --> CORE["herdr-core"]
    CORE --> S["비서"] & L["PM"] & W["팀장 여럿"]
    S & L & W --> CLI["Claude Code · Codex · Gemini<br/>세션마다 고름"]
    CLI -- "MCP 도구<br/>request · team_assign · ask · post · file" --> D
    classDef own fill:#8b5cf6,stroke:#6d28d9,color:#ffffff
    classDef reuse fill:#f4f1fa,stroke:#b8a9d9,color:#1f1633
    class APP,D own
    class DB,CORE,S,L,W,CLI reuse
```

<sub>보라색은 IAMCEO가 직접 만든 것, 옅은 색은 가져다 쓴 것입니다.</sub>

### 가져다 쓴 것

| 맡은 일 | 쓰는 것 | 그래서 얻는 것 |
|---|---|---|
| AI와 코딩 도구 | 공식 [Claude Code](https://claude.com/claude-code) · [Codex CLI](https://github.com/openai/codex) · [Antigravity CLI](https://antigravity.google/docs/getting-started) | 쓰던 AI 구독과 로그인을 그대로 씁니다. API 키를 따로 만들 필요가 없습니다. CLI에 새 기능이 나오면 그대로 따라옵니다. |
| 터미널 세션 유지 | [herdr-core](https://github.com/herdrdev/herdr-core) | 앱을 닫거나 서버를 다시 켜도 세션이 살아 있어 일이 이어집니다. |
| AI와 주고받기 | [MCP](https://modelcontextprotocol.io) 표준 규약 | 보고와 요청이 도구 호출로 와서 전부 기록으로 남습니다. |
| 서버와 데이터 | [Bun](https://bun.sh) · SQLite | DB 서버를 따로 설치하지 않습니다. 데이터는 내 Mac의 폴더 하나(`~/.iamceo`: SQLite DB와 첨부 파일)에 있고, 서버가 하루에 한 번 검증한 백업을 만듭니다. 실행에 필요한 외부 패키지는 1개뿐입니다. |
| 터미널 화면 | [SwiftTerm](https://github.com/migueldeicaza/SwiftTerm) | 앱 안에서 팀장의 실제 터미널을 그대로 보고 직접 칠 수 있습니다. |
| 밖에서 접속 | [Tailscale](https://tailscale.com) | 포트를 열지 않고, 밖에서 접속할 때 중계 서버도 거치지 않습니다. 개발자가 운영하는 서버는 iPhone 알림 중계 하나뿐이며, 중계는 내 Mac에 접속할 수 없습니다. |
| 알림 · 비밀 보관 · 상시 실행 | macOS 알림 · APNs · Keychain · launchd | macOS와 iOS가 원래 하는 방식 그대로입니다. iPhone 알림은 개발자의 중계나 자신의 키로 보냅니다 → [알림](#알림) |

### 설계 원칙

- **공식 CLI를 고치지 않습니다.** Claude Code, Codex, Antigravity CLI가 내 계정 로그인으로 대화형 터미널에서 돕니다. IAMCEO는 역할 지침과 MCP 연결, 그 세션에만 쓰는 설정과 훅만 더하고, CLI의 전역 설정 파일은 건드리지 않습니다.
- **상태를 추측하지 않습니다.** 일하는 중인지 끝났는지는 CLI가 남기는 기록으로 판단하고, 승인 창처럼 기록에 없는 것만 터미널 화면에서 확인합니다. 알 수 없으면 자동 입력을 멈추고 확인을 요청합니다.
- **보고와 요청은 도구 호출로 받습니다.** 보고(`post`), 결재 요청(`ask`), 자료(`file`), 일 맡기기(`team_assign`)가 모두 기록으로 남습니다. CLI가 터미널에 띄운 확인 창 가운데 일부는 화면을 읽어 결재 카드로 올립니다.

### 누가 결정하나

대표가 결정합니다. 다만 그중 일부는 서버가 강제하고, 일부는 에이전트가 지침으로 지키기로 한 약속입니다. 둘은 같지 않습니다.

| 규칙 | 지키는 방법 |
|---|---|
| 역할마다 쓸 수 있는 도구가 정해져 있습니다. 팀장에게 일을 맡기는 것은 PM만 할 수 있고, 비서는 팀장에게 직접 일을 맡길 수 없습니다. 프로젝트는 본사만 만듭니다. | **서버가 강제** |
| 에이전트가 받는 모든 글의 첫머리에 서버가 출처(대표, 비서, PM, 보고, 시스템)를 적습니다. 출처 표시를 흉내 낸 글은 인용으로 바꿉니다. | **서버가 강제** |
| PM이 대표의 말을 팀장에게 인용하면, 서버가 대표의 원문과 대조해, 확인한 원문인지 확인하지 못한 인용인지 표시합니다. | **서버가 강제** |
| 결재 답변은 질문한 팀장에게 서버가 직접 전달하며, PM이 중간에서 바꿀 수 없습니다. 비서에게 대화로 답하면 비서가 그 내용으로 결재에 대신 응답할 수 있고, 이 사실이 카드에 표시되며 대표가 다시 답할 수도 있습니다. | **서버가 강제** |
| 에이전트가 올리는 파일은 작업 폴더 안에 있어야 합니다. 비밀 폴더, 키 파일, IAMCEO 자신의 데이터는 거부합니다. | **서버가 강제** |
| push·배포, 삭제, 외부 전송, 비용이 드는 일은 대표가 직접 지시한 문장이 있을 때만 합니다. | **지침으로 약속** — 에이전트가 따르기로 한 것이지 막는 장치가 아닙니다. 실수를 줄이려고 훅으로 한 번 더 막는 것은 둘입니다: git 프로젝트의 강제 push 같은 위험한 git 명령, 추천안으로 먼저 시작한 일에서 답을 받기 전의 push·배포 |
| 비서는 파일을 읽거나 명령을 실행하지 않고 PM에게 넘깁니다. | **지침으로 약속** — 비서도 프로젝트 폴더에서 다른 세션과 같은 권한 방식으로 돕니다 |

커밋은 프로젝트 설정에 따라 다릅니다. 새로 만든 프로젝트에서는 팀장이 맡은 일에 필요한 커밋을 묻지 않고 합니다. 비서 없이 쓰다 0.4.0으로 업데이트한 프로젝트에서는 예전처럼 먼저 묻습니다. 자기 작업 폴더에서 일하는 팀장은 그 폴더 안에서는 묻지 않고 커밋합니다. 끝난 작은 일을 프로젝트에 합칠 때도 묻지 않지만, 커밋을 먼저 묻는 프로젝트에서는 합칠 때도 늘 묻습니다. push와 배포는 언제나 묻습니다.

서버는 대표가 한 말을 표시해 줄 뿐이고, 그 표시를 보고 멈추는 것은 에이전트입니다. 에이전트는 내 사용자 권한으로 돌기 때문에, 지침을 무시하면 `git push`를 실행할 수 있습니다. CLI가 먼저 멈추기를 원하면 권한 방식을 '위험할 때만 묻기'나 '매번 묻기'로 고르세요.

구성 요소는 [구조](docs/architecture.md), 모든 규칙은 [운영 원칙](docs/operating-model.md), 무엇을 믿고 무엇을 막는지는 [보안 설명서](docs/security.md)에 있습니다.

<details>
<summary><b>소스에서 빌드하기</b></summary>

필요한 것: Xcode 26, [XcodeGen](https://github.com/yonaskolb/XcodeGen), [Bun](https://bun.sh) 1.4.5 이상.

```sh
git clone https://github.com/yehsung/IAMCEO.git && cd IAMCEO
bun install
bun run build:native            # dist/native/IAMCEO.app
open -n dist/native/IAMCEO.app --args --demo   # 앱 안의 샘플 서버로 둘러보기(바깥에 연결하지 않음)
```

테스트는 임시 데이터 폴더·자동 포트·가짜 CLI로 격리된 환경에서 실행됩니다.

```sh
bun run check   # 타입 검사 · 서버 테스트 · 앱 테스트 · 서명 없는 빌드
```

iPhone에 직접 설치하려면 `native/project.yml`의 번들 ID와 팀을 자기 것으로 바꿉니다 → [네이티브 안내](native/README.md)

앱을 서명·공증해 내보내는 순서는 [릴리스 절차](docs/releasing.md)에 있습니다.

</details>

## 감사

IAMCEO는 여러 훌륭한 도구를 바탕으로 만들어졌습니다. 터미널 세션을 유지하는 일은 [herdr-core](https://github.com/herdrdev/herdr-core)(Apache-2.0)가, 터미널 화면은 [SwiftTerm](https://github.com/migueldeicaza/SwiftTerm)(MIT)이, 팀의 웹 작업은 [agent-browser](https://github.com/vercel-labs/agent-browser)(Apache-2.0)가 맡습니다. 함께 쓰는 외부 소프트웨어의 고지는 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)에 있습니다.

## 라이선스

IAMCEO는 **소스 공개형**입니다(Sustainable Use License 1.0 + IAMCEO 추가 허락).

- 개인·회사 안에서 쓰기, 고치기, 대가 없이 나누기, 고객 일을 하는 도구로 쓰기는 자유입니다.
- IAMCEO나 수정본을 판매하기, 유료 호스팅·SaaS로 제공하기, 상용 제품에 넣기는 별도 허가가 필요합니다.

자세한 설명은 [LICENSING.ko.md](docs/LICENSING.ko.md), 기여 방법은 [CONTRIBUTING.md](CONTRIBUTING.md), 취약점 신고는 [SECURITY.md](SECURITY.md)를 보세요. 2026년 11월 7일 전에 공개한 버전(v0.1.0 포함)은 AGPL-3.0-only로 배포됐고, 받은 사람은 그 권리를 그대로 가집니다.
