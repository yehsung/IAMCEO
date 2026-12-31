#if os(macOS)
import AppKit
import XCTest
@testable import IAMCEO

/// 전체 화면으로 들어가다 만 창은 창일 때의 배치로 돌아와야 한다(12-31: 로고가 숨은 채 남았다).
@MainActor final class WindowFullScreenTests: XCTestCase {
    func testLayoutReturnsWhenEnteringDoesNotFinish() async throws {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled, .resizable], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        var told: [Bool] = []
        window.contentView?.addSubview(WindowFullScreenReader.Probe { told.append($0) })
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(told, [false])
        NotificationCenter.default.post(name: NSWindow.willEnterFullScreenNotification, object: window)
        XCTAssertEqual(told, [false, true])
        try await Task.sleep(for: .seconds(WindowFullScreenReader.Probe.entryCheck + 0.5))
        XCTAssertEqual(told, [false, true, false])
    }
}
#endif
