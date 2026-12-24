import Foundation
import Security

// 0.4.0: 알림에 비서 글의 앞부분을 보인다(기본 꺼짐, 이 iPhone 에서 켠 사람만). 푸시에는 예전처럼 정해진 문구만 실려 온다.
// 알림 확장(IAMCEONotify)이 대표의 Mac 에서 직접 가져와 이 iPhone 안에서 바꾼다. 가져오지 못하면 정해진 문구 그대로다.
// 확장이 가진 것은 이 일만의 열쇠다: 자기에게 온 알림의 앞부분만 읽을 수 있고, 앱의 접속 코드가 든 키체인 그룹은 볼 수 없다.

/// 접속 자격이 다른 곳으로 따라가지 않게 넘겨보내기를 받지 않는다. 위젯과 알림 확장이 함께 쓴다.
final class NoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

/// 한 서버에서 앞부분을 읽는 데 쓰는 것.
struct NoticePreviewAccess: Codable, Sendable, Equatable {
    var endpoint: String
    /// 알림을 등록한 이 설치의 이름표.
    var device: String
    /// 앱이 만든 비밀(32바이트, base64url 43자). 서버는 해시만 가진다.
    var secret: String

    var token: String { "nk1.\(device).\(secret)" }

    static func newSecret() -> String? {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        return Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

/// 서버 id → 열쇠. 켜져 있을 때만 값이 있다: 앱이 적고 지우며 확장은 읽기만 한다. 시험은 다른 것을 끼운다(키체인을 만지지 않는다).
struct NoticePreviewVault: Sendable {
    let load: @Sendable () -> Data?
    let store: @Sendable (Data?) -> Void

    /// 프로젝트 이름과 같은 키체인 그룹(앱과 알림 확장만 가진다). Mac 과 그룹을 적지 않은 빌드는 nil.
    static let shared: NoticePreviewVault? = {
        #if os(iOS)
        (Bundle.main.object(forInfoDictionaryKey: "IAMCEONamesGroup") as? String).map { group in
            let item = NoticeKeychain(service: "com.iamceo.native.notice-preview", group: group)
            return NoticePreviewVault(load: { item.load("access") }, store: { item.store("access", $0) })
        }
        #else
        nil
        #endif
    }()

    func read() -> [String: NoticePreviewAccess] {
        load().flatMap { try? JSONDecoder().decode([String: NoticePreviewAccess].self, from: $0) } ?? [:]
    }
    func write(_ access: [String: NoticePreviewAccess]) { store(access.isEmpty ? nil : try? JSONEncoder().encode(access)) }
}

enum NoticePreview {
    /// 비서의 글일 수 있는 알림. 결재와 승인 알림은 묻지도 않는다.
    private static let reports: Set<String> = ["report_complete", "report_blocked"]
    /// 확장이 알림을 붙들고 있는 가장 긴 시간. Mac 이 자거나 멀리 있으면 이만큼 늦게 정해진 문구가 뜬다.
    static let limit: TimeInterval = 5

    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = limit
        config.timeoutIntervalForResource = limit
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    /// 이 알림의 앞부분을 물을 요청. 물을 것이 아니거나, 켜지 않았거나, 안전하게 보낼 수 없으면 nil.
    static func request(payload: [AnyHashable: Any], access: [String: NoticePreviewAccess], labels: (_ serverID: String) -> [String: ProjectLabel],
                        tailnetConnected: () -> Bool = { Tailnet.isConnected() }) -> URLRequest? {
        guard !access.isEmpty, let object = payload["iamceo"] as? [String: Any], let kind = object["kind"] as? String,
              let server = (object["serverId"] as? String).flatMap(UUID.init(uuidString:))?.uuidString.lowercased(),
              let event = (object["eventId"] as? String).flatMap(UUID.init(uuidString:))?.uuidString.lowercased(),
              let project = (object["target"] as? [String: Any])?["projectId"] as? String, let found = access[server] else { return nil }
        // 완료·막힘은 비서 모드 프로젝트에서만 비서의 말이다. 마지막 판정은 서버가 한다.
        guard kind == "secretary_reply" || reports.contains(kind) && labels(server)[project]?.secretary == true else { return nil }
        guard let base = URL(string: found.endpoint), let scheme = base.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let url = URL(string: "/api/push/preview/\(event)", relativeTo: base)?.absoluteURL, url.host == base.host,
              (try? Tailnet.checkBeforeSending(url, connected: tailnetConnected)) != nil else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: limit)
        request.httpShouldHandleCookies = false
        request.setValue("Bearer \(found.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    /// 받은 답의 글. 보일 것이 없으면(204, 오류, 모르는 모양) nil.
    static func text(_ data: Data?, _ response: URLResponse?) -> String? {
        struct Answer: Decodable { let text: String? }
        guard (response as? HTTPURLResponse)?.statusCode == 200, let data, data.count <= 16_384,
              let text = (try? JSONDecoder().decode(Answer.self, from: data))?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return String(text.prefix(200))
    }
}
