#if os(macOS)
import AppKit
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0(C10): 인용문의 글자 크기와 겹친 '>' 의 깊이.
@MainActor final class MarkdownQuoteTests: XCTestCase {
    private func height(_ text: String) -> CGFloat {
        _ = NSApplication.shared
        let host = NSHostingView(rootView: MarkdownText(text: text).environment(AppStore(persistCredentials: false)).environment(Router()).frame(width: 500))
        return host.fittingSize.height
    }

    /// 인용문에 넘기는 크기는 화면이 준 그대로다. 키운 값을 넘기면 iPhone 큰 글자에서 인용문만 두 번 커진다.
    func testTheQuoteGetsTheSizeBeforeScaling() {
        XCTAssertEqual(MarkdownText(text: "> 글", size: 14.5).baseSize, 14.5)
        XCTAssertEqual(MarkdownText(text: "> 글").baseSize, 15)
        XCTAssertEqual(height("> 인용한 글 한 줄"), height("인용한 글 한 줄"), accuracy: 0.5, "인용한 한 줄은 본문 한 줄과 높이가 같다")
    }

    func testDeeplyNestedQuotesStopAtEightAndKeepTheirText() {
        XCTAssertEqual(MarkdownText.maxQuoteDepth, 8)
        // 여덟 겹까지는 전처럼 겹쳐 그리고, 아주 많이 겹쳐도 한 줄은 한 줄로 그려진다.
        let one = height("글")
        XCTAssertEqual(height(String(repeating: "> ", count: 8) + "글"), one, accuracy: 0.5)
        XCTAssertEqual(height(String(repeating: ">", count: 20) + " 글"), one, accuracy: 0.5)
        let started = Date()
        XCTAssertGreaterThan(height(String(repeating: ">", count: 3_000) + " 글"), one, "남은 글은 줄을 바꿔 그대로 보인다")
        XCTAssertLessThan(Date().timeIntervalSince(started), 10)
    }
}
#endif
