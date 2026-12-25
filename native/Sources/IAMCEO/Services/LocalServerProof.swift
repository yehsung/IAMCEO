import CryptoKit
import Foundation

/// 0.5.0: 이 Mac 의 서버에 접속 코드를 보내기 전에, 그 포트에서 답하는 것이 정말 내 서버인지 본다(server/local-proof.ts 와 같은 약속).
/// 이 Mac 을 함께 쓰는 다른 사용자가 서버가 꺼진 사이 같은 포트를 열어 두면, 코드를 먼저 보내는 앱이 그 코드를 건네주게 된다.
/// 매번 새 무작위 값을 보내고 서버는 접속 코드로 만든 HMAC 을 돌려준다. 코드는 오가지 않는다.
/// 이 경로가 없는 옛 서버이거나 포트를 넘겨 쓰는 연결(ssh 전달)이면 그 포트를 연 프로그램이 이 계정의 것인지 본다(lsof 는 남의 프로그램을 보여 주지 않는다).
enum LocalServerProof {
    static let code = "CLIENT_LOCAL_SERVER"

    static func applies(to url: URL) -> Bool {
        #if os(macOS)
        return ["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host?.lowercased() ?? "")
        #else
        return false
        #endif
    }

    /// 답에는 서버가 요청을 받은 주소(127.0.0.1 또는 ::1)도 들어간다. 다른 사용자가 비어 있는 ::1 쪽 포트를 열고 진짜 서버의 답을 옮겨 와도 맞지 않는다.
    static func proof(accessCode: String, nonce: String, port: Int, host: String) -> String {
        let place = host.contains(":") ? "::1" : "127.0.0.1"
        return HMAC<SHA256>.authenticationCode(for: Data("iamceo-local-proof-1\n\(nonce)\n\(port)\n\(place)".utf8), using: SymmetricKey(data: Data(accessCode.utf8)))
            .map { String(format: "%02x", $0) }.joined()
    }

    static func nonce() -> String {
        SymmetricKey(size: .bits256).withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() }
    }

    /// 확인한 주소를 돌려준다. 접속 코드는 그 주소로만 보낸다(localhost 는 127.0.0.1 과 ::1 가운데 어디로 갈지 모른다).
    /// 확인되지 않으면 던진다. 서버가 꺼져 있거나 늦으면 연결 오류(URLError)가 그대로 난다.
    static func confirm(_ endpoint: URL, accessCode: String, session: URLSession,
                        ownsPort: @Sendable (String, Int) async -> Bool = { await LocalServerProof.ownsPort(host: $0, port: $1) },
                        isClosed: @Sendable (String, Int) async -> Bool = { await LocalServerProof.isClosed(host: $0, port: $1) }) async throws -> URL {
        let port = endpoint.port ?? (endpoint.scheme == "https" ? 443 : 80), host = endpoint.host ?? "127.0.0.1"
        var offline: (any Error)?, answered = false
        for place in host.lowercased() == "localhost" ? ["127.0.0.1", "::1"] : [host] {
            let url = pinned(endpoint, to: place)
            do {
                if try await isMine(url, host: place, port: port, accessCode: accessCode, session: session, ownsPort: ownsPort, isClosed: isClosed) { return url }
                answered = true
            } catch { offline = offline ?? error }
        }
        if !answered, let offline { throw offline }
        throw refusal(port)
    }

    /// 주소의 나머지는 그대로 두고 이 Mac 의 어느 주소로 보낼지만 바꾼다.
    static func pinned(_ url: URL, to host: String) -> URL {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return url }
        parts.host = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        return parts.url ?? url
    }

    /// 한 확인을 여러 요청이 나눠 기다린다. 부른 쪽은 저마다 제 제한 시간까지만 기다린다. 먼저 그만두어도 확인은 남은 요청을 위해 이어진다.
    static func wait(for check: Task<URL, any Error>, atMost limit: TimeInterval) async throws -> URL {
        let (answers, answer) = AsyncThrowingStream<URL, any Error>.makeStream()
        Task {
            do { answer.yield(try await check.value); answer.finish() }
            catch { answer.finish(throwing: error) }
        }
        let clock = Task {
            try await Task.sleep(for: .seconds(max(0, limit)))
            answer.finish(throwing: URLError(.timedOut))
        }
        defer { clock.cancel() }
        for try await url in answers { return url }
        throw CancellationError()
    }

    private static func isMine(_ endpoint: URL, host: String, port: Int, accessCode: String, session: URLSession,
                               ownsPort: @Sendable (String, Int) async -> Bool, isClosed: @Sendable (String, Int) async -> Bool) async throws -> Bool {
        struct Answer: Decodable { let proof: String }
        // 두 번까지 묻는다. 꺼지던 옛 서버가 답한 뒤 새 서버가 그 포트를 이어받았으면 두 번째에 새 서버가 제대로 답한다.
        for _ in 0..<2 {
            let nonce = nonce()
            guard let url = URL(string: "/api/local-proof?n=\(nonce)", relativeTo: endpoint)?.absoluteURL else { return false }
            var request = URLRequest(url: url)
            request.timeoutInterval = 30
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.httpShouldHandleCookies = false
            let (data, _) = try await session.data(for: request)
            if let answer = try? JSONDecoder().decode(Answer.self, from: data), answer.proof == proof(accessCode: accessCode, nonce: nonce, port: port, host: host) { return true }
            if await ownsPort(host, port) { return true }
            // 답한 프로그램이 그사이 꺼졌다(업데이트로 내려가던 서버). 남의 프로그램이 아니라 꺼진 서버이니 연결 오류로 알려 다시 시도하게 한다.
            if await isClosed(host, port) { throw URLError(.cannotConnectToHost) }
        }
        return false
    }

    private static func refusal(_ port: Int) -> APIError {
        APIError(status: 0, message: String(localized: "포트 \(String(port))에서 답한 프로그램이 이 계정의 IAMCEO 서버인지 확인하지 못해 접속 코드를 보내지 않았습니다. 이 Mac의 다른 사용자가 같은 포트를 쓰고 있는지 확인하세요."), code: code)
    }

    /// 이 포트를 이 계정의 프로그램이 열어 두었는가. 모든 주소로 연 것은 주소를 적은 물음에 나오지 않아 한 번 더 본다.
    static func ownsPort(host: String, port: Int) async -> Bool {
        #if os(macOS)
        let places = host.contains(":") ? ["[::1]", "[::]"] : ["127.0.0.1", "0.0.0.0"]
        for place in places {
            let found = try? await LocalHostService.run(URL(fileURLWithPath: "/usr/sbin/lsof"), arguments: ["-nP", "-a", "-iTCP@\(place):\(port)", "-sTCP:LISTEN"],
                                                        environment: ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin"], timeout: 5)
            if found == 0 { return true }
        }
        #endif
        return false
    }

    /// 이 포트를 아무도 열고 있지 않은가. 새로 연결해 거절될 때만 참이다(남아 있던 연결이 답하는 것에 속지 않는다). 아무것도 보내지 않는다.
    static func isClosed(host: String, port: Int) async -> Bool {
        guard let port = UInt16(exactly: port) else { return false }
        return await Task.detached { () -> Bool in
            let v6 = host.contains(":")
            let socket = Darwin.socket(v6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0)
            guard socket >= 0 else { return false }
            defer { close(socket) }
            guard fcntl(socket, F_SETFL, O_NONBLOCK) == 0 else { return false }
            let started: Int32
            if v6 {
                var place = sockaddr_in6()
                place.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size); place.sin6_family = sa_family_t(AF_INET6)
                place.sin6_port = port.bigEndian; place.sin6_addr = in6addr_loopback
                started = connect(socket, to: &place)
            } else {
                var place = sockaddr_in()
                place.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); place.sin_family = sa_family_t(AF_INET)
                place.sin_port = port.bigEndian; place.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
                started = connect(socket, to: &place)
            }
            if started == 0 { return false }
            if errno == ECONNREFUSED { return true }
            guard errno == EINPROGRESS else { return false }
            var waiting = pollfd(fd: socket, events: Int16(POLLOUT), revents: 0)
            guard poll(&waiting, 1, 1_000) == 1 else { return false }
            var problem: Int32 = 0, size = socklen_t(MemoryLayout<Int32>.size)
            return getsockopt(socket, SOL_SOCKET, SO_ERROR, &problem, &size) == 0 && problem == ECONNREFUSED
        }.value
    }
    private static func connect<Place>(_ socket: Int32, to place: inout Place) -> Int32 {
        withUnsafePointer(to: &place) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(socket, $0, socklen_t(MemoryLayout<Place>.size)) } }
    }
}
