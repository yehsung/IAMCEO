import Foundation

// 0.4.0 대화창에서 사이트 로그인: 서버와 주고받는 모양(shared/v040.ts 의 '대화창에서 사이트 로그인')과 요청.
// - 주소(origin·host·domain)는 모두 서버가 실제로 열린 화면에서 읽은 것이다. 앱은 그대로 보이고, 넣을 때 그대로 돌려준다.
// - 비밀번호·인증번호는 JSON 에 넣지 않고 바이트로 보낸다(SiteLoginBody). 초안·대기열·쓰기 기록을 거치지 않고, 저절로 다시 보내지 않는다.

struct SiteLoginFields: Codable, Sendable, Equatable {
    var id = false
    var password = false
}
/// 칸을 그리지 않고 화면을 보며 로그인해야 하는 이유.
enum SiteLoginViewOnly: String, SafeStringEnum { case noForm = "no_form", keypad, captcha, manyPasswords = "many_passwords", insecure, unknown }
enum SiteLoginBy: String, SafeStringEnum { case form, view, mac, ownerSaid = "owner_said", unknown }

/// Decision.siteLogin: 로그인 카드. 비밀번호·인증번호·아이디는 어디에도 없다.
struct DecisionSiteLogin: Codable, Sendable, Equatable {
    enum State: String, SafeStringEnum { case asked, checking, done, closed, unknown }
    var origin = ""
    var host = ""
    /// 굵게 보일 등록 도메인(host 의 끝부분).
    var domain = ""
    /// 이어서 할 화면의 host. host 와 다를 때만.
    var from: String? = nil
    /// 팀장이 적은 이유(확인된 말이 아니다).
    var reason = ""
    var by = ""
    var newSite = false
    var fields = SiteLoginFields()
    var viewOnly: SiteLoginViewOnly? = nil
    var state = State.unknown
    var doneBy: SiteLoginBy? = nil
    /// 0.5.0: 이 로그인을 하는 브라우저. 없으면 IAMCEO 브라우저.
    var browser: WebBrowserChoice? = nil
}

/// GET /api/site-logins/:id. 카드 하나의 지금.
struct SiteLoginState: Decodable, Sendable, Equatable {
    enum Phase: String, SafeStringEnum { case preparing, ready, sending, checking, code, view, unsure, ended, done, closed, unknown }
    enum Reason: String, SafeStringEnum {
        case wrong, moved, blocked, unclear, expired, failed, unknown
        case wrongCode = "wrong_code", tooMany = "too_many", passwordNext = "password_next", changePassword = "change_password", stillOut = "still_out", codeLocked = "code_locked"
        case noSpace = "no_space", noInternet = "no_internet", browserFailed = "browser_failed", noAside = "no_aside"
    }
    struct Busy: Codable, Sendable, Equatable { var project: String? = nil }
    /// preparing 에서만: 전용 브라우저를 받은 만큼(0~100, 아직 모르면 없다). updating 은 있던 것을 새 판으로 바꾸는 중.
    struct Progress: Decodable, Sendable, Equatable { var percent: Int? = nil; var updating = false }
    var id = ""
    var phase = Phase.unknown
    var reason: Reason? = nil
    /// 다음 submit 에 실을 차례. 서버가 받을 때마다 바뀐다.
    var attempt = ""
    var origin = ""
    var host = ""
    var domain = ""
    var newSite = false
    var fields = SiteLoginFields()
    var viewOnly: SiteLoginViewOnly? = nil
    var wrong = 0
    var lockWarning = false
    var busy: Busy? = nil
    var progress: Progress? = nil
    var expiresAt: String? = nil
    /// 화면 보기에서만: 이 기기가 보고 있지 않으면 false.
    var viewing: Bool? = nil
    /// 0.5.0: 카드의 browser 와 같다.
    var browser: WebBrowserChoice? = nil
}

/// GET …/frame. 그 탭의 그림 한 장과 지금 주소.
struct SiteLoginFrame: Decodable, Sendable, Equatable {
    struct Focus: Codable, Sendable, Equatable { var origin: String; var password: Bool }
    struct Dialog: Codable, Sendable, Equatable { var text: String }
    var seq = 0
    /// jpeg 의 base64.
    var image = ""
    var origin = ""
    var host = ""
    var domain = ""
    var secure = false
    /// 초점이 글자 칸에 있을 때만.
    var focus: Focus? = nil
    /// 화면에 아이디와 비밀번호 칸이 보통 모양으로 보인다. 카드의 칸으로 넣을 수 있다.
    var form = false
    var popup = false
    /// 사이트가 되묻는 말.
    var dialog: Dialog? = nil
    /// 0.5.0: 사이트가 다른 앱(간편 인증, 보안 프로그램)을 열려 해 막았다. 다음에 누를 때까지 남는다.
    var app = false
}
struct SiteLoginViewStart: Decodable, Sendable { let state: SiteLoginState; let key: String }

private struct SiteLoginKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}
extension SiteLoginFields {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: SiteLoginKey.self)
        id = c.lenient(Bool.self, forKey: SiteLoginKey("id")) ?? false
        password = c.lenient(Bool.self, forKey: SiteLoginKey("password")) ?? false
    }
}
extension DecisionSiteLogin {
    /// 주소가 빠졌으면 로그인 카드로 그리지 않는다(보통 결재로 보인다). 주소 없는 비밀번호 칸을 보이지 않게.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: SiteLoginKey.self)
        origin = try c.decode(String.self, forKey: SiteLoginKey("origin"))
        host = try c.decode(String.self, forKey: SiteLoginKey("host"))
        domain = try c.decode(String.self, forKey: SiteLoginKey("domain"))
        from = c.lenient(String.self, forKey: SiteLoginKey("from"))
        reason = c.lenient(String.self, forKey: SiteLoginKey("reason")) ?? ""
        by = c.lenient(String.self, forKey: SiteLoginKey("by")) ?? ""
        newSite = c.lenient(Bool.self, forKey: SiteLoginKey("newSite")) ?? false
        fields = c.lenient(SiteLoginFields.self, forKey: SiteLoginKey("fields")) ?? SiteLoginFields()
        viewOnly = c.lenient(SiteLoginViewOnly.self, forKey: SiteLoginKey("viewOnly"))
        state = c.lenient(State.self, forKey: SiteLoginKey("state")) ?? .unknown
        doneBy = c.lenient(SiteLoginBy.self, forKey: SiteLoginKey("doneBy"))
        browser = c.lenient(WebBrowserChoice.self, forKey: SiteLoginKey("browser"))
    }
}
extension SiteLoginState {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: SiteLoginKey.self)
        id = try c.decode(String.self, forKey: SiteLoginKey("id"))
        phase = try c.decode(Phase.self, forKey: SiteLoginKey("phase"))
        reason = c.lenient(Reason.self, forKey: SiteLoginKey("reason"))
        attempt = try c.decode(String.self, forKey: SiteLoginKey("attempt"))
        origin = try c.decode(String.self, forKey: SiteLoginKey("origin"))
        host = try c.decode(String.self, forKey: SiteLoginKey("host"))
        domain = try c.decode(String.self, forKey: SiteLoginKey("domain"))
        newSite = c.lenient(Bool.self, forKey: SiteLoginKey("newSite")) ?? false
        fields = c.lenient(SiteLoginFields.self, forKey: SiteLoginKey("fields")) ?? SiteLoginFields()
        viewOnly = c.lenient(SiteLoginViewOnly.self, forKey: SiteLoginKey("viewOnly"))
        wrong = c.lenient(Int.self, forKey: SiteLoginKey("wrong")) ?? 0
        lockWarning = c.lenient(Bool.self, forKey: SiteLoginKey("lockWarning")) ?? false
        busy = c.lenient(Busy.self, forKey: SiteLoginKey("busy"))
        progress = c.lenient(Progress.self, forKey: SiteLoginKey("progress"))
        expiresAt = c.lenient(String.self, forKey: SiteLoginKey("expiresAt"))
        viewing = c.lenient(Bool.self, forKey: SiteLoginKey("viewing"))
        browser = c.lenient(WebBrowserChoice.self, forKey: SiteLoginKey("browser"))
    }
}
extension SiteLoginState.Progress {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: SiteLoginKey.self)
        percent = c.lenient(Int.self, forKey: SiteLoginKey("percent"))
        updating = c.lenient(Bool.self, forKey: SiteLoginKey("updating")) ?? false
    }
}
extension SiteLoginFrame {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: SiteLoginKey.self)
        seq = try c.decode(Int.self, forKey: SiteLoginKey("seq"))
        image = try c.decode(String.self, forKey: SiteLoginKey("image"))
        origin = try c.decode(String.self, forKey: SiteLoginKey("origin"))
        host = try c.decode(String.self, forKey: SiteLoginKey("host"))
        domain = c.lenient(String.self, forKey: SiteLoginKey("domain")) ?? ""
        secure = c.lenient(Bool.self, forKey: SiteLoginKey("secure")) ?? false
        focus = c.lenient(Focus.self, forKey: SiteLoginKey("focus"))
        form = c.lenient(Bool.self, forKey: SiteLoginKey("form")) ?? false
        popup = c.lenient(Bool.self, forKey: SiteLoginKey("popup")) ?? false
        dialog = c.lenient(Dialog.self, forKey: SiteLoginKey("dialog"))
        app = c.lenient(Bool.self, forKey: SiteLoginKey("app")) ?? false
    }
}

/// POST …/submit 의 머리. 비밀번호와 인증번호는 여기에 넣지 않는다.
struct SiteLoginSubmitHead: Encodable, Sendable, Equatable {
    enum Kind: String, Encodable, Sendable { case id, password, code }
    var attempt: String
    var origin: String
    var kind: Kind
    var id: String? = nil
    var confirmNew: Bool? = nil
}
/// POST …/text 의 머리. hidden 이면 서버가 비밀번호 칸에만 넣는다. confirmNew 는 처음 보는 주소를 대표가 확인했다는 뜻이다.
struct SiteLoginTextHead: Encodable, Sendable, Equatable { var origin: String; var hidden: Bool; var confirmNew: Bool? = nil }

/// POST …/input. x·y 는 그림에 대한 비율(0~1), dy 는 화면 높이에 대한 비율(아래가 +).
enum SiteLoginInput: Encodable, Sendable, Equatable {
    enum Key: String, Encodable, Sendable { case enter, backspace, tab }
    case tap(x: Double, y: Double)
    case scroll(x: Double, y: Double, dy: Double)
    case key(Key)
    case answer(Bool)

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: SiteLoginKey.self)
        switch self {
        case .tap(let x, let y):
            try c.encode("tap", forKey: SiteLoginKey("kind")); try c.encode(x, forKey: SiteLoginKey("x")); try c.encode(y, forKey: SiteLoginKey("y"))
        case .scroll(let x, let y, let dy):
            try c.encode("scroll", forKey: SiteLoginKey("kind")); try c.encode(x, forKey: SiteLoginKey("x")); try c.encode(y, forKey: SiteLoginKey("y"))
            try c.encode(dy, forKey: SiteLoginKey("dy"))
        case .key(let key):
            try c.encode("key", forKey: SiteLoginKey("kind")); try c.encode(key, forKey: SiteLoginKey("key"))
        case .answer(let ok):
            try c.encode("answer", forKey: SiteLoginKey("kind")); try c.encode(ok, forKey: SiteLoginKey("ok"))
        }
    }
}

/// 비밀 값을 싣는 몸: 머리 JSON 한 줄, 줄바꿈 하나, 비밀 값의 UTF-8 바이트.
enum SiteLoginBody {
    static let contentType = "application/octet-stream"
    static let secretMax = 4_096
    static let idMax = 254

    static func join<Head: Encodable>(_ head: Head, _ secret: Data) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var body = try encoder.encode(head)
        body.append(0x0A)
        body.append(secret)
        return body
    }
    /// 서버가 받는 값인가: 비어 있지 않고, 4KB 안이고, 줄바꿈과 제어 글자가 없다.
    static func accepts(_ text: String) -> Bool {
        !text.isEmpty && text.utf8.count <= secretMax && !text.unicodeScalars.contains { $0.properties.generalCategory == .control }
    }
}

/// 사이트 로그인에 쓰는 요청. 시험이 바꿔 넣는다.
protocol SiteLoginService: Sendable {
    func siteLogin(id: String) async throws -> SiteLoginState
    func submitSiteLogin(id: String, head: SiteLoginSubmitHead, secret: Data) async throws -> SiteLoginState
    func checkSiteLogin(id: String, sure: Bool) async throws -> SiteLoginState
    func showSiteLogin(id: String) async throws -> SiteLoginState
    func stopSiteLogin(id: String) async throws -> SiteLoginState
    func viewSiteLogin(id: String, width: Int, height: Int) async throws -> SiteLoginViewStart
    /// 바뀐 것이 없으면 nil.
    func siteLoginFrame(id: String, key: String, after: Int) async throws -> SiteLoginFrame?
    func siteLoginInput(id: String, key: String, input: SiteLoginInput) async throws
    func siteLoginText(id: String, key: String, head: SiteLoginTextHead, secret: Data) async throws
}
extension APIClient: SiteLoginService {
    private static let siteLoginKey = "X-Site-Login-Key"
    private func siteLoginPath(_ id: String, _ rest: String = "") -> String { "/api/site-logins/\(Self.segment(id))\(rest)" }

    func siteLogin(id: String) async throws -> SiteLoginState { try await request(siteLoginPath(id)) }
    func submitSiteLogin(id: String, head: SiteLoginSubmitHead, secret: Data) async throws -> SiteLoginState {
        let data = try await sendSiteSecret(siteLoginPath(id, "/submit"), head: head, secret: secret)
        // 서버는 받았지만 답을 읽지 못했다. 넣지 않은 것으로 보면 두 번 넣게 되므로 '모름'(status 0)으로 알린다.
        do { return try JSONDecoder().decode(SiteLoginState.self, from: data) }
        catch { throw APIError(status: 0, message: "", code: Self.unreadableCode) }
    }
    func checkSiteLogin(id: String, sure: Bool) async throws -> SiteLoginState {
        struct Body: Encodable, Sendable { let sure: Bool? }
        return try await send(siteLoginPath(id, "/check"), body: Body(sure: sure ? true : nil))
    }
    /// 브라우저가 화면을 열 때까지 답이 오지 않는다. 느린 사이트를 기다린다.
    func showSiteLogin(id: String) async throws -> SiteLoginState { try await request(siteLoginPath(id, "/show"), method: "POST", timeout: 60) }
    func stopSiteLogin(id: String) async throws -> SiteLoginState { try await request(siteLoginPath(id), method: "DELETE") }
    func viewSiteLogin(id: String, width: Int, height: Int) async throws -> SiteLoginViewStart {
        try await send(siteLoginPath(id, "/view"), body: ["width": width, "height": height], timeout: 60)
    }
    func siteLoginFrame(id: String, key: String, after: Int) async throws -> SiteLoginFrame? {
        let (data, response) = try await raw(siteLoginPath(id, "/frame?after=\(after)"), headers: [Self.siteLoginKey: key])
        return response.statusCode == 204 ? nil : try JSONDecoder().decode(SiteLoginFrame.self, from: data)
    }
    func siteLoginInput(id: String, key: String, input: SiteLoginInput) async throws {
        _ = try await raw(siteLoginPath(id, "/input"), method: "POST", body: JSONEncoder().encode(input), contentType: "application/json", headers: [Self.siteLoginKey: key])
    }
    func siteLoginText(id: String, key: String, head: SiteLoginTextHead, secret: Data) async throws {
        _ = try await sendSiteSecret(siteLoginPath(id, "/text"), head: head, secret: secret, headers: [Self.siteLoginKey: key])
    }
    /// 이 함수가 만든 몸은 보낸 뒤 0 으로 덮는다. URLSession 이 안에서 만든 복사본까지 지웠다고는 할 수 없다.
    private func sendSiteSecret<Head: Encodable & Sendable>(_ path: String, head: Head, secret: Data, headers: [String: String] = [:]) async throws -> Data {
        var body = try SiteLoginBody.join(head, secret)
        defer { body.resetBytes(in: 0..<body.count) }
        return try await raw(path, method: "POST", body: body, contentType: SiteLoginBody.contentType, timeout: 30, headers: headers).0
    }
}
