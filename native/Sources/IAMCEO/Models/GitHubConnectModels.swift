import Foundation

// 0.5.0 GitHub 계정 연결: 서버와 주고받는 모양(shared/v040.ts 의 'GitHub 계정 연결')과 요청.
// - 로그인은 GitHub 화면에서 하고 토큰은 메인 컴퓨터의 gh 만 다룬다. 앱에는 화면에 보일 일회용 코드만 온다.
// - 코드는 이 값(메모리)과 대표가 누른 복사에만 있다. 초안·기록·알림에 넣지 않는다.

/// Decision.githubConnect: GitHub 연결 카드.
struct DecisionGitHubConnect: Codable, Sendable, Equatable {
    enum State: String, SafeStringEnum { case open, done, closed, unknown }
    var state = State.unknown
    /// 연결한 계정 이름(@ 없이). done 일 때만.
    var account: String? = nil
}

/// /api/github/login 의 답.
struct GitHubLogin: Codable, Sendable, Equatable {
    enum Phase: String, SafeStringEnum { case starting, waiting, verifying, succeeded, failed, cancelled, expired, unknown }
    /// 기기 코드를 넣는 곳. 이 주소가 아니면 열지 않는다.
    static let deviceURL = "https://github.com/login/device"

    var id: String
    var phase: Phase
    var code: String? = nil
    var url: String? = nil
    var expiresAt: String? = nil
    var account: String? = nil
    /// 안 된 까닭 한 문장. 서버가 보고 언어로 준다.
    var error: String? = nil

    /// 아직 끝나지 않았다. 모르는 새 단계도 끝난 것으로 보지 않는다.
    var isActive: Bool {
        switch phase {
        case .starting, .waiting, .verifying, .unknown: true
        case .succeeded, .failed, .cancelled, .expired: false
        }
    }
    var page: URL? { url == Self.deviceURL ? URL(string: Self.deviceURL) : nil }
}

private struct GitHubConnectKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}
extension DecisionGitHubConnect {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubConnectKey.self)
        state = c.lenient(State.self, forKey: GitHubConnectKey("state")) ?? .unknown
        account = c.lenient(String.self, forKey: GitHubConnectKey("account"))
    }
}
extension GitHubLogin {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GitHubConnectKey.self)
        id = try c.decode(String.self, forKey: GitHubConnectKey("id"))
        phase = try c.decode(Phase.self, forKey: GitHubConnectKey("phase"))
        code = c.lenient(String.self, forKey: GitHubConnectKey("code"))
        url = c.lenient(String.self, forKey: GitHubConnectKey("url"))
        expiresAt = c.lenient(String.self, forKey: GitHubConnectKey("expiresAt"))
        account = c.lenient(String.self, forKey: GitHubConnectKey("account"))
        error = c.lenient(String.self, forKey: GitHubConnectKey("error"))
    }
}

/// GitHub 연결에 쓰는 요청. 시험이 바꿔 넣는다.
protocol GitHubLoginService: Sendable {
    /// 이미 도는 것이 있으면 서버가 그것을 준다. 그래서 답을 듣지 못했을 때 다시 눌러도 된다.
    func startGitHubLogin() async throws -> GitHubLogin
    /// 시작한 적이 없으면 nil.
    func gitHubLogin() async throws -> GitHubLogin?
    func cancelGitHubLogin() async throws -> GitHubLogin?
}
extension APIClient: GitHubLoginService {
    private static let gitHubLoginPath = "/api/github/login"
    func startGitHubLogin() async throws -> GitHubLogin { try await request(Self.gitHubLoginPath, method: "POST", timeout: 30) }
    func gitHubLogin() async throws -> GitHubLogin? { try await request(Self.gitHubLoginPath) }
    func cancelGitHubLogin() async throws -> GitHubLogin? { try await request(Self.gitHubLoginPath, method: "DELETE") }
}

extension Decision {
    /// 대화창에서 하는 로그인 카드(사이트 로그인, GitHub 연결). 선택지·메모·숫자 키로 답하지 않는다.
    var isSignIn: Bool { siteLogin != nil || githubConnect != nil }
    /// 로그인이 끝난 카드. 카드 그대로 남는다. 하지 않기로 했거나 서버가 거둔 카드는 작은 한 줄이 된다.
    var signedIn: Bool {
        guard status != "open" else { return false }
        if let siteLogin { return SiteLoginCard.succeeded(self, siteLogin) }
        guard let githubConnect else { return false }
        return githubConnect.state == .done || githubConnect.state != .closed && choice == "done"
    }
}
