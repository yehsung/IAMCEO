import XCTest
@testable import IAMCEO

/// 0.5.0: 이 Mac 의 포트에서 답하는 것이 내 서버인지 확인하기 전에는 접속 코드를 보내지 않는다.
final class LocalServerProofTests: XCTestCase {
    /// 서버(server/local-proof.ts)와 같은 값을 낸다. tests/sec-local-proof.test.ts 에도 같은 값이 있다.
    func testMatchesTheServersAnswer() {
        let nonce = String(repeating: "n", count: 32)
        XCTAssertEqual(LocalServerProof.proof(accessCode: "vector-code", nonce: nonce, port: 7878, host: "127.0.0.1"), "5e31b5ac79102e6fdadfc277bc97d5b1ae57e6bde552fbc22ee04afdc61dd5df")
        XCTAssertEqual(LocalServerProof.proof(accessCode: "vector-code", nonce: nonce, port: 7878, host: "::1"), "897a975705a9be5c115ec52e4662208fe518318871f28daaee4d4c42a63ca829")
        let nonces = Set((0..<20).map { _ in LocalServerProof.nonce() })
        XCTAssertEqual(nonces.count, 20)
        XCTAssertTrue(nonces.allSatisfy { $0.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil })
    }

    func testPinsTheConfirmedAddress() {
        XCTAssertEqual(LocalServerProof.pinned(URL(string: "http://localhost:7878/a%20b?c=1")!, to: "127.0.0.1").absoluteString, "http://127.0.0.1:7878/a%20b?c=1")
        XCTAssertEqual(LocalServerProof.pinned(URL(string: "http://localhost:7878/a")!, to: "::1").absoluteString, "http://[::1]:7878/a")
    }

    #if os(macOS)
    func testChecksOnlyAddressesOnThisMac() {
        for inside in ["http://127.0.0.1:7878", "http://localhost:7878", "http://[::1]:7878"] { XCTAssertTrue(LocalServerProof.applies(to: URL(string: inside)!), inside) }
        for outside in ["https://mac.tail0000.ts.net", "http://100.64.0.7:7878"] { XCTAssertFalse(LocalServerProof.applies(to: URL(string: outside)!), outside) }
    }

    // 확인 요청에 정해 둔 답만 하는 세션. 접속 코드가 실린 요청이 오면 표시한다.
    private func session(_ answer: @escaping @Sendable (URLRequest) -> (Int, Data)) -> URLSession {
        ProofStub.answer.value = answer
        ProofStub.sentCode.value = false
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ProofStub.self]
        return URLSession(configuration: configuration)
    }
    private let place = URL(string: "http://127.0.0.1:7878")!

    /// 꺼지던 옛 서버가 503 으로 답한 뒤 포트가 닫혔으면 남의 프로그램이 아니라 꺼진 서버다. 거절로 멈추지 않고 연결 오류로 알린다.
    func testAServerThatClosedWhileCheckingIsOfflineNotAStranger() async {
        let session = session { _ in (503, Data("{}".utf8)) }
        defer { session.invalidateAndCancel() }
        do {
            _ = try await LocalServerProof.confirm(place, accessCode: "code", session: session, ownsPort: { _, _ in false }, isClosed: { _, _ in true })
            XCTFail("확인되지 않은 서버를 받아들였다")
        } catch { XCTAssertEqual((error as? URLError)?.code, .cannotConnectToHost) }
        XCTAssertFalse(ProofStub.sentCode.value)
    }

    /// 포트가 아직 열려 있고 내 것이라는 증거가 없으면 지금처럼 거절한다.
    func testAProgramThatKeepsAnsweringIsStillRefused() async {
        let session = session { _ in (200, Data(#"{"proof":"00"}"#.utf8)) }
        defer { session.invalidateAndCancel() }
        do {
            _ = try await LocalServerProof.confirm(place, accessCode: "code", session: session, ownsPort: { _, _ in false }, isClosed: { _, _ in false })
            XCTFail("확인되지 않은 서버를 받아들였다")
        } catch { XCTAssertEqual((error as? APIError)?.code, LocalServerProof.code) }
        XCTAssertFalse(ProofStub.sentCode.value)
    }

    /// 옛 서버가 답한 뒤 새 서버가 같은 포트를 이어받았으면 새 값으로 한 번 더 물어 확인한다.
    func testANewServerThatTookOverThePortIsConfirmedOnTheSecondQuestion() async throws {
        let asked = ProofBox(0)
        let session = session { request in
            asked.value += 1
            guard asked.value > 1 else { return (503, Data("{}".utf8)) }
            let nonce = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first?.value ?? ""
            return (200, Data(#"{"proof":"\#(LocalServerProof.proof(accessCode: "code", nonce: nonce, port: 7878, host: "127.0.0.1"))"}"#.utf8))
        }
        defer { session.invalidateAndCancel() }
        let confirmed = try await LocalServerProof.confirm(place, accessCode: "code", session: session, ownsPort: { _, _ in false }, isClosed: { _, _ in false })
        XCTAssertEqual(confirmed.host, "127.0.0.1")
        XCTAssertEqual(asked.value, 2)
    }

    /// 확인을 기다리는 시간은 부른 요청의 제한 시간을 넘지 않는다. 함께 기다리던 다른 요청은 답을 그대로 받는다.
    func testEachRequestWaitsNoLongerThanItsOwnLimit() async throws {
        let place = place
        let check = Task { () async throws -> URL in try await Task.sleep(for: .milliseconds(1_500)); return place }
        async let patient = LocalServerProof.wait(for: check, atMost: 30)
        let started = ContinuousClock.now
        do { _ = try await LocalServerProof.wait(for: check, atMost: 0.1); XCTFail("제한 시간을 넘겨 기다렸다") }
        catch { XCTAssertEqual((error as? URLError)?.code, .timedOut) }
        XCTAssertLessThan(ContinuousClock.now - started, .milliseconds(1_200))
        let answer = try await patient
        XCTAssertEqual(answer, place)
    }

    func testClosedPortMeansARefusedConnection() async throws {
        let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); address.sin_family = sa_family_t(AF_INET); address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(socket, $0, size) == 0 && getsockname(socket, $0, &size) == 0 }
        }
        XCTAssertTrue(bound)
        let port = Int(UInt16(bigEndian: address.sin_port))
        XCTAssertEqual(listen(socket, 4), 0)
        let open = await LocalServerProof.isClosed(host: "127.0.0.1", port: port)
        XCTAssertFalse(open)
        close(socket)
        let closed = await LocalServerProof.isClosed(host: "127.0.0.1", port: port)
        XCTAssertTrue(closed)
    }
    #endif
}

#if os(macOS)
private final class ProofBox<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}
private final class ProofStub: URLProtocol, @unchecked Sendable {
    static let answer = ProofBox<@Sendable (URLRequest) -> (Int, Data)>({ _ in (500, Data()) })
    static let sentCode = ProofBox(false)
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if request.value(forHTTPHeaderField: "Authorization") != nil { Self.sentCode.value = true }
        let (status, data) = Self.answer.value(request)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
#endif
