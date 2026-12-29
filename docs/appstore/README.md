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

두 언어가 같은 화면 다섯 장을 씁니다. 샘플은 앱 화면 언어를 따르므로 앱을 영어로 열면 영어 샘플이 나옵니다. Both languages use the same five screens; the sample follows the app's language.

1. 아잉이와의 대화 · Chat with Aing
2. 아잉이를 눌러 연 화면(지금 일) · The screen that opens when you tap Aing
3. 결재함의 카드 · A decision in the Inbox
4. 팀 · Team
5. 상태 · Status

- 앱에서 '샘플로 둘러보기'로 열어 찍거나, DEBUG 빌드를 `xcrun simctl launch <기기> com.yehsung.iamceo -AppleLanguages "(en)" --demo --tour --screen <화면> [--open <id>]`로 엽니다(한국어는 `"(ko)"`). 실행 인자의 언어는 저장된 언어 선택을 바꾸지 않습니다. `--tour`는 앱의 '샘플로 둘러보기'와 같은 샘플을 엽니다. Open the sample from the app, or launch a DEBUG build with these arguments; `--tour` opens the same sample as "Explore the sample" in the app.
- 같은 화면을 저장소 소개에도 씁니다: `docs/assets/`(한국어), `docs/assets/en/`(영어). The repository README uses the same screens.

## 심사 메모(영어) · App Review notes

App Store Connect 는 메모를 4,000바이트까지 받습니다(시험이 확인합니다). App Store Connect accepts up to 4,000 bytes; the test checks it.

```text
IAMCEO is a remote client for a developer tool: the user's own self-hosted IAMCEO server on the user's Mac (free, source-available: https://github.com/yehsung/IAMCEO). It runs AI coding command-line tools (Claude Code, Codex CLI, Google's Antigravity CLI) that the user installed and signed in to. The app sends instructions, answers approval requests and shows progress. No IAMCEO accounts; conversations, decisions and files stay on the user's Mac.

HOW TO REVIEW WITHOUT A MAC SERVER
On the first screen, below "or", tap "Explore the sample": an example company running inside the app (no account, no network requests). It opens a project with five tabs: Aing (chat with the assistant), Inbox, Team, Files and Status. Press quick replies, answer decisions and see to-dos in Inbox, open documents in Files, and see example AI usage limits in Status. Tap the character at the top for current work. Anything else you write gets the reply that this is a sample. The top-left button lists projects. To leave, tap "Connect to a Mac". All states, names, dates and figures are fictional. Adding projects or staff and the live terminal are not available in the sample. It follows the app's language, English or Korean (Settings > General > Language).

THIRD-PARTY AI (Guideline 5.1.2(i))
The app has no AI model and never contacts an AI service itself; it connects only to the user's own Mac. What the user writes, and file contents needed for the work, are sent by the AI tools on that Mac to the provider the user chose (Anthropic, OpenAI or Google), under the user's own account and that provider's terms. When creating a project the user picks the AI for the "assistant" role (Google's Antigravity CLI is preselected). In an older project that had no assistant, it starts on an AI already used there; nothing goes to another provider until the user chooses it. If the assistant's AI reaches its usage limit, another of the user's AIs can answer until it resets: only after the user agrees, only with AIs the user agreed to, and it can be turned off in Settings > AI models. The app description and privacy policy say this. The developer receives none of it.

NOTIFICATIONS
Sent by the user's Mac server, so not available in the sample. A Mac with its own Apple push key sends to Apple directly; others use a small relay run by the developer on Google Cloud Functions. The relay receives only the device token, the kind of notification (for a tool approval a fixed category such as "delete"; for a new AI tool version its name and version; when the assistant's AI changes, the two AI names), random IDs, an expiry time and the text language, never message content. It stores nothing it receives.

WIDGETS
Widgets show data from the user's own Mac. Live Activities need the Mac's own Apple push key, so a normal App Store installation and the sample do not show them.

AI TOOL SIGN-IN
Settings > AI models > AI accounts signs the tools on the Mac in to another of the user's own accounts. The app opens the provider's own page (claude.com, auth.openai.com or accounts.google.com) in Safari and, for Claude Code and Antigravity, returns the one-time code shown there. It never sees passwords or tokens. Not in the sample.

WEBSITE SIGN-IN AND GITHUB
If work needs a website login, a card in the chat takes the username and password and sends them only to the user's Mac, which signs in to that site. IAMCEO does not store the password. GitHub is connected with a one-time code entered on github.com. Not in the sample.

CONNECTING TO A REAL SERVER (optional)
Needs an Apple silicon Mac (macOS 14+) with IAMCEO (brew install --cask yehsung/tap/iamceo), one of the AI tools signed in, and Tailscale (a private network app) on both devices, same account. On the Mac open Settings > Connect iPhone and scan the QR code. Without Tailscale the QR button stays off; the sample still works.

No in-app purchases, ads or tracking. The camera is used only for the pairing QR code and photos the user attaches.
```
