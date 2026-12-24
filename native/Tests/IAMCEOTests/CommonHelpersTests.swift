import Foundation
import XCTest
@testable import IAMCEO

/// 화면마다 따로 있던 '파일 크기 글'을 하나로 모았다. 예전 세 함수(대화·자료·로컬 파일)와 같은 글인지 고정한다.
final class CommonHelpersTests: XCTestCase {
    /// 0.3.5 의 로컬 파일 화면이 쓰던 계산 그대로(그 화면만 Int64 를 받았다).
    private func before(_ size: Int64) -> String {
        if size < 1024 { return "\(size) B" }
        if size < 1024 * 1024 { return "\(Int((Double(size) / 1024).rounded())) KB" }
        return String(format: "%.1f MB", Double(size) / (1024 * 1024))
    }

    func testFileSizeTextIsUnchanged() {
        let edges: [Int64] = [-1, 0, 1, 1023, 1024, 1535, 1536, 49_152, 1_048_063, 1_048_064, 1_048_575, 1_048_576, 2_411_724, 52_428_800,
                              3_221_225_472, 9_007_199_254_740_993, .max]
        for size in edges { XCTAssertEqual(fileSizeText(Int(size)), before(size), "\(size)") }
        for step in 0..<4_000 { let size = Int64(step) * 797; XCTAssertEqual(fileSizeText(Int(size)), before(size), "\(size)") }
        XCTAssertEqual([512, 49_152, 2_411_724].map(fileSizeText), ["512 B", "48 KB", "2.3 MB"])
    }
}
