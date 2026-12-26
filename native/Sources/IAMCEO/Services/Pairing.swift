import Foundation
#if canImport(Darwin)
import Darwin
#endif

/// Connection failures describe recovery without guessing whether the Mac is asleep.
enum ConnectionRecovery {
    /// 서버는 이 Mac과 Tailscale 주소로만 열린다. 같은 Wi-Fi에 있는 것만으로는 붙지 못한다.
    static let checklist = isMac
        ? String(localized: "IAMCEO 서버가 켜져 있는지, 서버 주소가 맞는지 확인해 주세요. 다른 Mac에 연결한다면 두 Mac의 Tailscale이 켜져 있고 같은 계정으로 로그인되어 있는지, 그 Mac이 깨어 있는지도 확인해 주세요.")
        : String(localized: "두 기기의 Tailscale이 켜져 있고 같은 계정으로 로그인되어 있는지, Mac이 깨어 있고 IAMCEO가 켜져 있는지, 서버 주소가 맞는지 확인해 주세요.")

    /// 401 을 뜻하는 서버 코드. 영어 화면에서는 그 문장이 영어로 오므로(ServerErrorDisplay) 코드의 두 문장으로 알아본다.
    static let unauthorizedCodes = ["unauthorized", "device_revoked", "auth_changed", "agent_token_invalid"]

    static func isUnauthorized(_ raw: String) -> Bool {
        let text = raw.lowercased()
        return text.contains("401") || text.contains("인증이 필요") || text.contains("unauthorized")
            || unauthorizedCodes.contains { ServerErrorText.matches(raw, code: $0) }
    }

    static func reason(_ raw: String) -> String {
        if isUnauthorized(raw) {
            return String(localized: "접속 코드가 맞지 않거나 바뀌었습니다. Mac에서 새 QR을 만들어 다시 연결해 주세요.")
        }
        let text = raw.lowercased()
        if text.contains("timed out") || text.contains("시간이 초과") || text.contains("timeout") {
            return String(localized: "Mac의 응답을 기다리다 시간이 지났습니다.")
        }
        return friendlyLoadError(APIError(status: 0, message: raw), what: "Mac 연결", verb: "확인하지")
    }

    static func showsSavedConnection(endpoint: String, accessCode: String, useQR: Bool) -> Bool {
        !useQR && !endpoint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !accessCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// Mac 연결 화면의 '다른 방법으로 연결'. 처음에는 접혀 있고, 접힌 쪽이 답인 때에만 스스로 펴진다.
struct ConnectionFold: Equatable {
    enum Reason: Hashable {
        /// 다른 Mac 의 서버를 쓰던 사람이다(저장한 주소가 이 Mac 이 아니다).
        case otherMac
        /// '이 Mac에서 시작'이 되지 않았다.
        case startFailed
        /// 접속 코드가 맞지 않는다. 새 코드를 넣는 칸이 접힌 쪽에 있다.
        case codeRejected
        /// iPhone 에서 여는 연결 링크를 이 Mac 에서 열었다.
        case phoneLink
    }
    private(set) var open = false
    /// 이미 한 번 펴 준 까닭. 사람이 접은 뒤에는 저절로 되풀이하는 연결이 같은 까닭으로 다시 펴지 않는다.
    private var noted: Set<Reason> = []

    /// 이 Mac 의 서버에 닿지 않은 것뿐이면 nil: 그때의 답은 '이 Mac에서 시작'이다.
    static func reason(thisMac: Bool, startFailed: Bool, rawError: String?) -> Reason? {
        if startFailed { return .startFailed }
        if rawError == PairingLink.phoneOnlyMessage { return .phoneLink }
        if let rawError, ConnectionRecovery.isUnauthorized(rawError) { return .codeRejected }
        return thisMac ? nil : .otherMac
    }

    mutating func note(_ reason: Reason?) {
        guard let reason, noted.insert(reason).inserted else { return }
        open = true
    }
    mutating func toggle() { open.toggle() }
    /// 사람이 다시 해 본다. 같은 까닭으로 또 안 되면 다시 펴 준다.
    mutating func retry() { noted.subtract([.startFailed, .codeRejected]) }
}

/// A consumed/expired QR alone is not evidence of a connected phone.
struct PairingCompletion: Decodable, Sendable {
    let code: String
    let status: String
    func confirms(_ expectedCode: String) -> Bool { code == expectedCode && status == "connected" }
}

/// The link inside the Mac's QR code: `iamceo://pair?c=<one-time code>&u=<tailnet url>&u=…`.
/// It never carries the access code; the phone trades the one-time code for it over Tailscale.
struct PairingLink: Sendable, Equatable {
    static let scheme = "iamceo"
    let code: String
    let urls: [URL]

    init(code: String, urls: [URL]) {
        self.code = code
        self.urls = urls
    }

    init?(url: URL) {
        guard Self.isPairingURL(url),
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        let code = items.first { $0.name == "c" }?.value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        // Only plain origins on a Tailscale address (or loopback for the simulator / same Mac) are accepted. Any other
        // address in a link is dropped, HTTPS included: a link must not be able to point the app at an outside server.
        // (Typing an address by hand on the connection screen is a separate path and still takes any HTTPS host.)
        let urls = items.filter { $0.name == "u" }.compactMap { $0.value }.compactMap { (try? ServerEndpoint($0))?.url }
            .filter { Self.acceptsHost($0.host ?? "") }
        guard !code.isEmpty, !urls.isEmpty else { return nil }
        self.code = code
        self.urls = urls
    }

    /// An `iamceo://pair` link at all, whether or not its addresses are acceptable (to say why it was not opened).
    static func isPairingURL(_ url: URL) -> Bool {
        url.scheme?.lowercased() == scheme && url.host?.lowercased() == "pair"
    }

    /// Tailscale addresses (100.64.0.0/10, the tailnet's IPv6 range, *.ts.net device names) and this device itself.
    static func acceptsHost(_ raw: String) -> Bool {
        let host = raw.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
        return host == "localhost" || host == "127.0.0.1" || host == "::1" || Tailnet.isTailnetHost(host)
    }

    /// Mac 에서 연 연결 링크에 대한 답.
    static let phoneOnlyMessage = String(localized: "이 링크는 iPhone에서 여는 연결 QR입니다.")
    static let rejectedMessage = String(localized: "연결 링크를 열지 않았습니다. 주소가 Tailscale 주소가 아니거나 링크가 온전하지 않습니다. Mac의 설정 → iPhone 연결에서 나온 QR을 써 주세요.")

    var url: URL {
        var parts = URLComponents()
        parts.scheme = Self.scheme
        parts.host = "pair"
        parts.queryItems = [URLQueryItem(name: "c", value: code)] + urls.map { URLQueryItem(name: "u", value: $0.absoluteString) }
        return parts.url!
    }
}

/// A pairing link held until the owner confirms where it leads. Built by `AppStore.receivePairingLink`.
struct PairingRequest: Sendable, Equatable, Identifiable {
    /// The Mac's one-time code lives five minutes (server `PAIR_CODE_TTL_MS`). A request older than that cannot
    /// succeed, so it is dropped instead of waiting on screen.
    static let lifetimeSeconds: TimeInterval = 300
    static var lifetime: Duration { .seconds(lifetimeSeconds) }
    static let expiredMessage = String(localized: "연결 QR의 유효 시간이 지났습니다. Mac에서 새 QR을 만들어 다시 찍어 주세요.")

    let id = UUID()
    let link: PairingLink
    let device: String
    /// A Mac is already connected (or saved) and this link leads to a different one.
    let replacesCurrent: Bool
    /// 샘플을 둘러보는 중에 연 링크. 좋다고 하면 샘플을 끝내고 연결한다.
    var endsSample = false
    var receivedAt = Date()

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }

    func isExpired(at now: Date = Date()) -> Bool { now.timeIntervalSince(receivedAt) >= Self.lifetimeSeconds }

    /// The addresses the one-time code would be sent to, as the owner can check them against the Mac's screen.
    var addresses: String {
        var seen: Set<String> = []
        return link.urls.compactMap(\.host).filter { seen.insert($0).inserted }.joined(separator: ", ")
    }
    var title: String { endsSample ? String(localized: "샘플을 끝내고 이 Mac에 연결할까요?") : replacesCurrent ? String(localized: "연결할 Mac을 바꿀까요?") : String(localized: "이 Mac에 연결할까요?") }
    var message: String {
        String(localized: "주소: \(addresses)") + (replacesCurrent ? String(localized: "\n지금 연결된 Mac을 끊고 이 서버로 바꿉니다.") : "")
            + (endsSample ? "\n" + String(localized: "샘플에서 바꾼 내용은 사라집니다.") : "")
            + String(localized: "\n내 Mac의 IAMCEO 설정에서 만든 QR인지 확인하세요. 다른 곳에서 받은 링크면 연결하지 마세요.")
    }
    var confirmTitle: String { replacesCurrent ? String(localized: "이 서버로 바꾸기") : String(localized: "연결") }

    /// True when a server is already in use and the link could lead anywhere else: it is the same Mac only when
    /// every address in the link is one that Mac is known by (the address in use, plus the Tailscale addresses the
    /// Mac itself reported over the signed-in connection). One address outside that set makes it a replacement,
    /// because the one-time code is offered to the link's addresses in order.
    static func replaces(currentEndpoint: String?, serverAddresses: [String] = [], link: PairingLink) -> Bool {
        guard let currentEndpoint, host(currentEndpoint) != nil else { return false }
        let known = knownHosts(endpoint: currentEndpoint, serverAddresses: serverAddresses)
        return !link.urls.allSatisfy { url in host(url.absoluteString).map(known.contains) ?? false }
    }

    /// The hosts one Mac is known by. Of what the server reports, only Tailscale addresses count: every server
    /// also listens on 127.0.0.1, which on another device is not that Mac.
    static func knownHosts(endpoint: String, serverAddresses: [String]) -> Set<String> {
        Set([endpoint].compactMap(host) + serverAddresses.compactMap(host).filter(Tailnet.isTailnetHost))
    }

    private static func host(_ address: String) -> String? {
        guard let host = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines))?.host?
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased(), !host.isEmpty else { return nil }
        return host
    }
}

/// Response of `POST /api/pair/start` (Mac, authenticated).
struct PairStart: Decodable, Sendable {
    let code: String
    let expiresAt: String
    let ttlSeconds: Int
    let urls: [String]
    /// 0.4.0: 이 서버가 Tailscale 주소를 연 적이 있는가. 옛 서버는 보내지 않는다(nil).
    var tailnetSeen: Bool? = nil
}

/// Mac 의 'iPhone 연결' 창이 QR 을 보여도 되는지, 아니면 무엇을 먼저 해야 하는지.
enum PairingReadiness: Equatable, Sendable {
    case ready
    /// Tailscale 주소를 연 적이 없다. 설치부터 해야 할 수 있다.
    case needsTailscale
    /// 연 적은 있지만 지금 주소가 없다(옛 서버도 이쪽이다).
    case tailscaleOff
    /// 숫자 주소(http://100.x)뿐이라 iPhone 이 막는다. MagicDNS 이름이나 HTTPS 주소가 있어야 한다.
    case needsMagicDNS

    init(urls: [URL], tailnetSeen: Bool?) {
        if urls.isEmpty { self = tailnetSeen == false ? .needsTailscale : .tailscaleOff }
        else { self = urls.contains(where: Self.phoneAccepts) ? .ready : .needsMagicDNS }
    }

    /// iPhone 앱이 막지 않는 주소인가: HTTPS, 또는 앱이 평문을 허락받은 ts.net 이름.
    static func phoneAccepts(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" || url.host?.lowercased().hasSuffix(".ts.net") == true
    }
}

private struct PairClaimRequest: Encodable, Sendable { let code: String; let device: String }
private struct PairClaimResponse: Decodable, Sendable { let accessCode: String; let confirmationToken: String? }

enum PairingClient {
    /// 서버 루프가 십수 초 막혀도 기다린다. 먼저 포기하면 서버가 뒤늦게 코드를 소비해 QR을 다시 만들어야 한다. 코드 수명(5분) 안이다.
    static let claimTimeout: TimeInterval = 30
    /// C8: TLS 가 맺어지기 전에 끝난 실패. https 요청은 아직 서버에 닿지 않았으므로 코드가 쓰이지 않았고, 다음 주소를 시도해도 된다.
    static let tlsFailures: Set<URLError.Code> = [.secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
        .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid, .clientCertificateRejected, .clientCertificateRequired]
    static let magicDNSMessage = String(localized: "이 QR에는 iPhone에서 연결할 수 있는 주소가 없습니다. Tailscale 관리 화면의 DNS 설정에서 MagicDNS를 켠 뒤 Mac에서 새 QR을 만들어 주세요.")
    #if os(iOS)
    static let tailnetOffMessage = String(localized: "이 iPhone의 Tailscale이 꺼져 있어 연결하지 않았습니다. Tailscale 앱에서 연결을 켠 뒤 QR을 다시 찍어 주세요.")
    #else
    static let tailnetOffMessage = String(localized: "이 Mac의 Tailscale이 꺼져 있어 연결하지 않았습니다. Tailscale을 켠 뒤 연결 링크를 다시 열어 주세요.")
    #endif

    /// Trades the one-time code for the access code, trying each address in the QR. Returns the origin that answered.
    /// C8: Tailscale 주소로 가는 평문 주소는 이 기기의 Tailscale 이 켜져 있을 때만 시도한다(https 주소는 그대로 시도한다).
    static func claim(_ link: PairingLink, device: String, session: URLSession? = nil,
                      tailnetConnected: @Sendable () -> Bool = { Tailnet.isConnected() }) async throws -> (endpoint: String, accessCode: String, confirmationToken: String?) {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = claimTimeout
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        let ownedSession = session == nil
        let session = session ?? URLSession(configuration: config, delegate: PairingRedirectDelegate(), delegateQueue: nil)
        defer { if ownedSession { session.invalidateAndCancel() } }
        var lastError: Error = APIError(status: 0, message: String(localized: "짝 맺기 응답을 확인하지 못했습니다. Mac과 이 기기의 Tailscale 연결을 확인한 뒤 Mac에서 새 QR을 만들어 주세요."))
        var skippedPlain = false, reachedNone = false
        for base in link.urls {
            // 보내지 않았으므로 코드는 그대로다. 다음 주소(https)가 있으면 그것을 시도한다.
            if Tailnet.needsTailnet(base), !tailnetConnected() { skippedPlain = true; continue }
            var request = URLRequest(url: base.appendingPathComponent("pair/claim"))
            request.httpMethod = "POST"
            request.timeoutInterval = claimTimeout
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(PairClaimRequest(code: link.code, device: device))
            do {
                let (data, response) = try await session.data(for: request)
                guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
                guard (200..<300).contains(http.statusCode) else {
                    let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                    // A refused code is final; trying another address would only burn an attempt.
                    throw APIError(status: http.statusCode, message: (object?["error"] as? String ?? String(localized: "짝 맺기를 거절했습니다 (\(http.statusCode)).")) + String(localized: " 응답을 놓쳤다면 Mac에서 새 QR을 만들어 주세요."))
                }
                let result = try JSONDecoder().decode(PairClaimResponse.self, from: data)
                guard !result.accessCode.isEmpty else { throw URLError(.badServerResponse) }
                let origin = base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                return (origin, result.accessCode, result.confirmationToken)
            } catch let error as APIError {
                throw error
            } catch {
                if Task.isCancelled { throw CancellationError() }
                // Only a definite pre-connection failure can safely try another origin.
                // A timeout/invalid response may follow consumption of this one-time code.
                if let network = error as? URLError, [.cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .notConnectedToInternet].contains(network.code) {
                    lastError = APIError(status: 0, message: String(localized: "Mac에 닿지 않습니다. Tailscale 연결을 확인한 뒤 Mac에서 새 QR을 만들어 주세요."))
                    reachedNone = true
                    continue
                }
                // iOS 가 숫자 주소로 가는 평문 요청을 보내기 전에 막았다. 코드는 쓰이지 않았으므로 다음 주소를 시도한다.
                // 이름 주소가 있었는데 닿지 못한 것이면 그 까닭을 그대로 둔다.
                if let network = error as? URLError, network.code == .appTransportSecurityRequiresSecureConnection {
                    if !reachedNone { lastError = APIError(status: 0, message: magicDNSMessage) }
                    continue
                }
                // C8: HTTPS 주소의 인증서를 맺지 못했다. 요청이 서버에 닿기 전이라 다음 주소를 시도한다.
                if let network = error as? URLError, base.scheme?.lowercased() == "https", tlsFailures.contains(network.code) {
                    lastError = APIError(status: 0, message: String(localized: "Mac의 HTTPS 주소에 안전하게 연결하지 못했습니다. Mac에서 새 QR을 만들어 다시 찍어 주세요."))
                    continue
                }
                throw APIError(status: 0, message: String(localized: "짝 맺기 응답을 확인하지 못했습니다. 코드는 이미 사용됐을 수 있습니다. Mac에서 새 QR을 만들어 다시 찍어 주세요."))
            }
        }
        if skippedPlain { throw APIError(status: 0, message: tailnetOffMessage) }
        throw lastError
    }
}

private final class PairingRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
