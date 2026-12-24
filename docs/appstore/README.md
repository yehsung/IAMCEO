# App Store 등록 정보 · App Store listing

iPhone 앱(번들 `com.yehsung.iamceo`)의 App Store 등록 정보를 언어마다 한 파일로 둡니다. 올리는 일은 릴리스 담당이 App Store Connect(웹 또는 API)에서 합니다. 이 폴더는 글의 원본입니다.
The iPhone app's App Store listing, one file per language. The release owner uploads it in App Store Connect (web or API); this folder holds the source text.

| 파일 · File | App Store Connect 지역 · Locale |
|---|---|
| [ko.md](ko.md) | 한국어 `ko` (기본 지역 · primary locale) |
| [en.md](en.md) | English (U.S.) `en-US` |

## 칸과 자리 · Fields

각 파일의 `## <칸>` 아래 ```` ```text ```` 상자의 글을 그대로 옮깁니다. Copy the text block under each `## <field>` heading as is.

| 칸 · Field | App Store Connect | API | 한도 · Limit |
|---|---|---|---|
| `name` | 앱 정보 → 이름 · App Information → Name | `appInfoLocalizations.name` | 2–30자 · chars |
| `subtitle` | 앱 정보 → 부제 · Subtitle | `appInfoLocalizations.subtitle` | 30 |
| `promotionalText` | 버전 → 프로모션 텍스트 · Promotional Text | `appStoreVersionLocalizations.promotionalText` | 170 |
| `description` | 버전 → 설명 · Description | `appStoreVersionLocalizations.description` | 4,000 |
| `keywords` | 버전 → 키워드 · Keywords | `appStoreVersionLocalizations.keywords` | 100 |
| `whatsNew` | 버전 → 이 버전의 새로운 기능 · What's New | `appStoreVersionLocalizations.whatsNew` | 4,000 |

- 지원 URL·개인정보 처리방침 URL은 한국어 지역에 등록된 주소를 영어 지역에도 그대로 씁니다(처리방침 [PRIVACY.md](../../PRIVACY.md)는 한·영이 한 문서에 있습니다). Use the same Support URL and Privacy Policy URL as the Korean locale; PRIVACY.md has both languages in one document.
- `tests/appstore-listing.test.ts`가 두 파일의 칸이 모두 있는지, 한도를 넘지 않는지, 영어 파일에 한글이 없는지, 키워드에 상표·앱 이름이 없는지, 새로운 기능에서 iPhone 알림을 말하는 줄이 Mac 서버 판 조건(예: 0.2.6 이상)을 밝히는지, 설명이 알림 중계를 밝히는지를 확인합니다. The test checks that every field is present and within its limit, that the English file has no Korean, that keywords carry no trademarks, and that any mention of iPhone notifications states the Mac server version it needs (for example 0.2.6 or later), and that the description mentions the notification relay.
- 새 버전마다 `whatsNew`를 고칩니다. 앞 스토어 판 뒤에 iPhone에서 바뀐 것만 5~8줄로 적고, 새 Mac 서버가 필요한 줄마다 그 판을 밝힙니다. 꺼 둔 채 내보내는 기능은 설명과 `whatsNew`에서 그 줄을 뺍니다. Update `whatsNew` for every version: five to eight changes since the previous store version, each saying which Mac server it needs. Remove the lines for features that ship turned off.

## 스크린샷 · Screenshots

두 언어가 같은 화면 다섯 장을 씁니다. 비서 모드 화면이며, 샘플은 앱 화면 언어를 따르므로 앱을 영어로 열면 영어 샘플이 나옵니다. Both languages use the same five screens, all in assistant mode; the sample follows the app's language.

1. 아잉이와의 대화 · Chat with Aing
2. 아잉이를 눌러 연 화면(지금 일) · The screen that opens when you tap Aing
3. 결재함의 카드 · A decision in the Inbox
4. 현황 · Status
5. 자료 · Files

- 앱에서 '샘플로 둘러보기'로 열어 찍거나, DEBUG 빌드를 `xcrun simctl launch <기기> com.yehsung.iamceo -AppleLanguages "(en)" --demo --tour --screen <화면> [--open <id>]`로 엽니다(한국어는 `"(ko)"`). 실행 인자의 언어는 저장된 언어 선택을 바꾸지 않습니다. `--tour`는 앱의 '샘플로 둘러보기'와 같은 샘플을 엽니다. Open the sample from the app, or launch a DEBUG build with these arguments; `--tour` opens the same sample as "Explore the sample" in the app.
- 같은 화면을 저장소 소개에도 씁니다: `docs/assets/`(한국어), `docs/assets/en/`(영어). The repository README uses the same screens.

## 심사 메모(영어) · App Review notes

```text
IAMCEO is a remote client for a developer tool: the user's own self-hosted IAMCEO server, which runs on the user's Mac (free, source-available: https://github.com/yehsung/IAMCEO). The server runs AI coding command-line tools (Claude Code, Codex CLI and Google's Antigravity CLI) that the user installed and signed in to on their Mac; the iPhone app lets the user give instructions, answer approval requests, and follow progress. There are no accounts, and all conversations, decisions and files stay on the user's Mac.

HOW TO REVIEW WITHOUT A MAC SERVER
On the first screen, below the "or" divider, tap "Explore the sample". The sample is a complete example company running inside the app (no account, no network requests). It opens a project in assistant mode with five tabs: Aing (chat with the assistant), Inbox, Team, Files and Status. You can press quick replies and see the request being taken up, answer decisions in the chat or the Inbox, open the documents in Files, and see to-dos and current work in Status. If you write something else to the assistant, it answers that this is a sample and no real work is done. Tap the character at the top of any tab to open the larger "Now" screen. The button at the top left opens the project list; other sample projects without assistant mode have the tabs Home, Inbox, Team, Chat and Files. Changes stay on the device. To leave the sample, tap "Connect to a Mac". The sample deliberately shows states this app exists to surface, such as a staff member waiting for the user's decision; these are example data, not app errors. The names, dates and figures in the sample are fictional. Adding projects or staff and the live terminal are not available in the sample. The sample appears in English or Korean, following the app's language (Settings > General > Language, or the Language menu at the bottom of the first screen).

NOTIFICATIONS
Notifications are sent by the user's Mac server (version 0.2.5 or later), so they cannot be tried from the sample. If the user's Mac has its own Apple push key it sends to Apple directly. Otherwise it sends the request to a small relay run by the developer on Google Cloud Functions, which forwards it to the Apple Push Notification service. The relay receives only the device token, the kind of notification (for a tool approval, a fixed category such as "delete" or "upload"), random IDs, an expiry time and the language of the text (Korean or English), never message content; it uses fixed notification text for each kind and stores nothing it receives. The iPhone app itself never contacts the relay. The notification extension only adds the project name, which it reads on the device.

WIDGETS
The Home Screen widgets show data from the user's own Mac server. A Live Activity is offered only when the user's Mac has its own Apple push key, so it does not appear in a normal App Store installation or in the sample.

AI COMMAND-LINE TOOL SIGN-IN
Settings > AI models > AI accounts shows which account the Claude Code, Codex and Antigravity tools on the user's Mac use and lets the user sign them in to another of the user's own accounts. The app only opens the provider's own sign-in page (claude.com, auth.openai.com or accounts.google.com) in Safari and, for Claude Code and Antigravity, sends back the one-time code that page shows; the tool on the Mac completes the sign-in and keeps its own credentials. The app never sees passwords or tokens, and IAMCEO itself still has no accounts. Not available in the sample.

CONNECTING TO A REAL SERVER (optional for review)
Requirements: an Apple silicon Mac on macOS 14+ with IAMCEO installed (brew install --cask yehsung/tap/iamceo), Claude Code installed and signed in on that Mac (the assistant uses Gemini at first, which needs the Antigravity CLI; it can be switched to Claude or Codex), and Tailscale (a free private-network/VPN app) signed in to the same account on both the Mac and the iPhone, as with other self-hosted remote tools. Then open IAMCEO on the Mac, go to Settings > Connect iPhone, and scan the QR code with this app. On a device without Tailscale, the first screen shows "Turn on Tailscale" and the QR button stays off. This is expected and only concerns real pairing; the sample works without it. No login or account is required; pairing uses a one-time code.

THIRD-PARTY AI (Guideline 5.1.2(i))
This app does not send user data to any third-party AI service and contains no AI model. It connects only to the user's own Mac. The AI command-line tools on that Mac are installed, signed in to, and paid for by the user, under their providers' terms, outside this app.

The interface is in English and Korean. No accounts, in-app purchases, ads, or tracking. The camera is used only to scan the pairing QR code and to take photos the user chooses to attach.
```
