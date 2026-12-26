import SwiftUI
import XCTest
@testable import IAMCEO

/// 오래 켜 둔 앱에 쌓이던 것들(12-26)이 다시 생기지 않는지 본다.
@MainActor final class MemoryHoldTests: XCTestCase {
    /// 새 글이 떠오르는 효과가 클로저를 들면 부르는 대화 화면과 그때의 글 목록이 행마다 남는다.
    func testArrivalEffectHoldsNoClosure() {
        for effect in [ChatArrivalEffect(id: "m", mine: false, in: ChatArrivals()), ChatArrivalEffect()] {
            for child in Mirror(reflecting: effect).children {
                XCTAssertFalse(String(describing: type(of: child.value)).contains("->"), child.label ?? "")
            }
        }
    }
}
