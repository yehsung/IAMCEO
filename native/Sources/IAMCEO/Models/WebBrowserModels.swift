import Foundation

// 0.5.0 웹 일에 쓸 브라우저 고르기: 서버와 주고받는 모양(shared/v040.ts 의 WebBrowserChoice·WebBrowserInfo).
// 서버에 하나이고 모든 프로젝트가 함께 쓴다. 능력 값 webBrowserChoice 가 없는 서버에는 이 칸도 경로도 없다.

/// Settings.webBrowser 와 로그인 카드의 browser.
enum WebBrowserChoice: Codable, Sendable, Hashable {
    /// IAMCEO 브라우저(처음 값).
    case own
    /// 그 Mac 에 깔린 Aside.
    case aside
    /// 직접 적은 이름. 로그인은 Mac 에서 직접 한다.
    case custom(String)
    /// 이 앱이 모르는 새 종류. 서버에 보내지 않는다.
    case unknown

    private enum Key: String, CodingKey { case kind, name }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "own": self = .own
        case "aside": self = .aside
        case "custom":
            let name = c.lenient(String.self, forKey: .name) ?? ""
            self = name.isEmpty ? .unknown : .custom(name)
        default: self = .unknown
        }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        switch self {
        case .own: try c.encode("own", forKey: .kind)
        case .aside: try c.encode("aside", forKey: .kind)
        case .custom(let name): try c.encode("custom", forKey: .kind); try c.encode(name, forKey: .name)
        // 던지지 않는다: 설정이 바뀌었는지 견줄 때도 이 글자를 쓴다(AppStore.same). 보내지 않는 것은 saveWebBrowser 가 막는다.
        case .unknown: try c.encode("unknown", forKey: .kind)
        }
    }

    static let nameMax = 40
    /// 저장할 이름: 앞뒤 빈칸을 뺀다. 비었거나 40자를 넘거나 줄바꿈·제어 글자, 팀의 지침을 깨뜨릴 수 있는 기호가 있으면 nil. 마지막 판단은 서버가 한다(web_browser_name).
    static func savedName(_ text: String) -> String? {
        let name = text.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.unicodeScalars.count <= nameMax,
              !name.unicodeScalars.contains(where: { [.control, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory) || $0.properties.isBidiControl || "`{}[]<>".unicodeScalars.contains($0) }) else { return nil }
        return name
    }
}

/// GET /api/site-browser.
struct WebBrowserInfo: Decodable, Sendable, Equatable {
    /// 그 Mac 에 Aside 가 있는가.
    var aside = false
    /// IAMCEO 브라우저에 지울 로그인 상태가 있을 수 있다.
    var logins = false
}
extension WebBrowserInfo {
    private enum Key: String, CodingKey { case aside, logins }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        aside = c.lenient(Bool.self, forKey: .aside) ?? false
        logins = c.lenient(Bool.self, forKey: .logins) ?? false
    }
}

extension APIClient {
    func webBrowser() async throws -> WebBrowserInfo { try await request("/api/site-browser") }
    /// IAMCEO 브라우저를 껐다가 로그인 상태를 지울 때까지 답이 오지 않는다.
    func clearSiteLogins() async throws -> WebBrowserInfo { try await request("/api/site-browser/logins", method: "DELETE", timeout: 30) }
}
