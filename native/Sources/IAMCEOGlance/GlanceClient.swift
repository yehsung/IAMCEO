import Foundation

/// 접속 코드가 다른 곳으로 따라가지 않게 넘겨보내기를 받지 않는다.
private final class GlanceNoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

/// 위젯 확장의 서버 읽기. 앱의 APIClient 는 확장에 없다. 지키는 것은 같다: 접속 코드는 머리글로만, 넘겨보내기 없음,
/// Tailscale 주소로 가는 평문 요청은 이 기기의 Tailscale 이 켜져 있을 때만.
struct GlanceClient: Sendable {
    let access: GlanceAccess
    var session: URLSession = GlanceClient.shared
    var tailnetConnected: @Sendable () -> Bool = { Tailnet.isConnected() }

    /// 확장에 주어지는 시간은 짧다. 닿지 않는 Mac 을 오래 기다리지 않는다.
    static let shared: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 15
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration: config, delegate: GlanceNoRedirects(), delegateQueue: nil)
    }()

    func request(_ path: String, method: String = "GET", body: Data? = nil) throws -> URLRequest {
        guard let base = URL(string: access.endpoint), let scheme = base.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let url = URL(string: path, relativeTo: base)?.absoluteURL, url.host == base.host else { throw URLError(.badURL) }
        try Tailnet.checkBeforeSending(url, connected: tailnetConnected)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpShouldHandleCookies = false
        request.setValue("Bearer \(access.code)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(access.language.rawValue, forHTTPHeaderField: "Accept-Language")
        if let body { request.httpBody = body; request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        return request
    }

    /// 새 값이거나 받지 못한 까닭.
    func read() async -> Result<Glance, GlanceFailure> {
        do {
            let (data, response) = try await session.data(for: request("/api/glance"))
            return Self.result(status: (response as? HTTPURLResponse)?.statusCode ?? 0, data: data)
        } catch { return .failure(GlanceFailure(Tailnet.isOffError(error) ? .tailscaleOff : .unreachable)) }
    }

    static func result(status: Int, data: Data) -> Result<Glance, GlanceFailure> {
        switch status {
        case 200..<300:
            guard let glance = try? JSONDecoder().decode(Glance.self, from: data) else { return .failure(GlanceFailure(.unreadable)) }
            return .success(glance)
        case 401, 403: return .failure(GlanceFailure(.refused))
        case 404: return .failure(GlanceFailure(.outdated))
        default: return .failure(GlanceFailure(.unreadable))
        }
    }
}
struct GlanceFailure: Error, Equatable {
    let trouble: GlanceTrouble
    init(_ trouble: GlanceTrouble) { self.trouble = trouble }
}

/// 마지막으로 받은 값. 확장 자신의 캐시 폴더에만 있고, 연결이 바뀌거나 없어지면 지운다.
struct GlanceCache: Sendable {
    struct Saved: Codable, Sendable, Equatable { var endpoint: String; var receivedAt: Date; var glance: Glance }
    let file: URL
    static let standard = GlanceCache(file: URL.cachesDirectory.appending(path: "glance.json"))

    func read(for endpoint: String) -> Saved? {
        guard let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode(Saved.self, from: data), saved.endpoint == endpoint else { return nil }
        return saved
    }
    func write(_ saved: Saved) {
        guard let data = try? JSONEncoder().encode(saved) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    func clear() { try? FileManager.default.removeItem(at: file) }
}

/// 위젯이 부르는 한 번의 읽기.
struct GlanceLoader: Sendable {
    var vault: any GlanceAccessVault = GlanceKeychain.shared
    var cache = GlanceCache.standard
    var fetch: @Sendable (GlanceAccess) async -> Result<Glance, GlanceFailure> = { await GlanceClient(access: $0).read() }

    func load(now: Date = Date()) async -> (moment: GlanceMoment, language: GlanceText.Language?) {
        switch await vault.read() {
        case .locked: return (GlanceMoment(glance: nil, receivedAt: nil, trouble: .locked, now: now), nil)
        case .missing:
            cache.clear()
            return (GlanceMoment(glance: nil, receivedAt: nil, trouble: .unlinked, now: now), nil)
        case .found(let access):
            switch await fetch(access) {
            case .success(let glance):
                cache.write(.init(endpoint: access.endpoint, receivedAt: now, glance: glance))
                return (GlanceMoment(glance: glance, receivedAt: now, now: now), access.language)
            case .failure(let failure):
                if failure.trouble == .refused { cache.clear() }
                let last = cache.read(for: access.endpoint)
                return (GlanceMoment(glance: last?.glance, receivedAt: last?.receivedAt, trouble: failure.trouble, now: now), access.language)
            }
        }
    }
}
