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
    #endif
}
