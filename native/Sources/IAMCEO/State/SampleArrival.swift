#if DEBUG
import Foundation

/// 0.4.0 견본: 비서로 옮겨 온 사람이 처음 보는 화면들. 견본 프로젝트(고객 문의 자동화)를 그 상태로 연다.
/// `--demo --arrival <갈래> --screen chat`
enum SampleArrival: String, CaseIterable {
    /// '이제 비서에게 말하면 돼요' 안내 카드(비서는 Claude, Gemini 는 바로 쓸 수 있음).
    case intro
    /// 안내 카드에 직접 고친 총괄 규칙 줄까지 붙은 가장 긴 모양.
    case introRules = "intro-rules"
    /// 비서를 띄우는 중. 잠시 뒤 저절로 준비된다.
    case starting
    /// 비서가 쓸 AI 에 로그인해야 한다. 써 본 다른 AI 로 바꿀 수 있다.
    case needsAI = "needs-ai"
    /// 쓰던 AI 가 모두 안 되고 쓴 적 없는 Gemini 만 준비돼 있다.
    case needsAIOffer = "needs-ai-offer"
    /// 비서가 쓸 AI 가 Mac 에 설치되어 있지 않다. 바꿀 다른 AI 도 없다.
    case notInstalled = "not-installed"
    /// 바꿀 수 있는 AI 가 둘이라 단추 대신 메뉴가 된다.
    case manyAIs = "many-ais"
    /// 비서를 시작하지 못했다.
    case failed
    /// 서버가 비서로 바꾸지 못한 프로젝트. 지금은 총괄이 답한다.
    case missing
    /// 위와 같고, '다시 시도'가 503 으로 실패한다.
    case retryFails = "retry-fails"
    /// 실행을 꺼 둔 프로젝트. 팀 화면에서 시작해야 비서가 답한다.
    case runnerOff = "runner-off"
    /// PM 이 옛 실행기의 세션에 남아 있다.
    case legacyPM = "legacy-pm"
    /// 새 앱이 옛 서버에 붙었다.
    case oldServer = "old-server"

    static let launch = LaunchOptions.demo ? LaunchOptions.value(after: "--arrival").flatMap(Self.init(rawValue:)) : nil

    var alwaysSecretary: Bool { self != .oldServer }
    /// 비서가 없는 프로젝트로 열어야 보이는 갈래.
    var withoutSecretary: Bool { self == .missing || self == .retryFails || self == .oldServer }
    /// 안내 카드가 뜨는 갈래.
    var showsIntro: Bool { self == .intro || self == .introRules }

    /// Project.secretary.setup(shared/types.ts SecretarySetup).
    var setup: [String: Any]? {
        switch self {
        case .starting: ["state": "starting"]
        case .needsAI: ["state": "needs_ai", "cli": "claude", "reason": "login_needed", "used": ["codex"]]
        case .needsAIOffer: ["state": "needs_ai", "cli": "claude", "reason": "login_needed", "used": [String](), "offer": ["gemini"]]
        case .notInstalled: ["state": "needs_ai", "cli": "codex", "reason": "not_installed", "used": [String]()]
        case .manyAIs: ["state": "needs_ai", "cli": "gemini", "reason": "login_needed", "used": ["claude", "codex"]]
        case .failed: ["state": "failed", "cli": "claude", "error": LaunchOptions.demo && AppLanguage.current == .en ? "The CLI exited right after it started" : "CLI가 켜지자마자 꺼졌습니다"]
        case .intro, .introRules, .missing, .retryFails, .runnerOff, .legacyPM, .oldServer: nil
        }
    }
}
#endif
