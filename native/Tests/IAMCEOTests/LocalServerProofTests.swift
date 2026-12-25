import XCTest
@testable import IAMCEO

/// 0.5.0: 이 Mac 의 포트에서 답하는 것이 내 서버인지 확인하기 전에는 접속 코드를 보내지 않는다.
final class LocalServerProofTests: XCTestCase {
    /// 서버(server/local-proof.ts)와 같은 값을 낸다. tests/sec-local-proof.test.ts 에도 같은 값이 있다.
    func testMatchesTheServersAnswer() {
        XCTAssertEqual(LocalServerProof.proof(accessCode: "vector-code", nonce: String(repeating: "n", count: 32), port: 7878),
                       "ba30ed8170eb00c69061cf2e8b281595941c3c5062f20f199ab63e78ba551943")
        let nonces = Set((0..<20).map { _ in LocalServerProof.nonce() })
        XCTAssertEqual(nonces.count, 20)
        XCTAssertTrue(nonces.allSatisfy { $0.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil })
    }

    #if os(macOS)
    func testChecksOnlyAddressesOnThisMac() {
        for inside in ["http://127.0.0.1:7878", "http://localhost:7878", "http://[::1]:7878"] { XCTAssertTrue(LocalServerProof.applies(to: URL(string: inside)!), inside) }
        for outside in ["https://mac.tail0000.ts.net", "http://100.64.0.7:7878"] { XCTAssertFalse(LocalServerProof.applies(to: URL(string: outside)!), outside) }
    }
    #endif
}
