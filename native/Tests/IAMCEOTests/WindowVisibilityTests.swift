import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.3.5(앱-1): 화면이 꺼지거나 가려진 창에서도 맥동 점 하나가 앱의 메인 스레드를 계속 돌렸다(코어의 약 40%).
@MainActor final class WindowVisibilityTests: XCTestCase {
    func testMovesOnlyInAVisibleTabOfAVisibleWindow() {
        var values = EnvironmentValues()
        XCTAssertTrue(values.ceMoves)
        values.ceWindowVisible = false; XCTAssertFalse(values.ceMoves)
        values.ceWindowVisible = true; values.ceTabVisible = false; XCTAssertFalse(values.ceMoves)
    }

    #if os(macOS)
    func testPulseRunsAsALayerAnimationAndStopsOffWindow() throws {
        let view = LayerPulseView(frame: NSRect(x: 0, y: 0, width: 8, height: 8))
        view.show(color: .systemPurple, size: 8)
        XCTAssertNil(view.dot.animation(forKey: LayerPulseView.key))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 80, height: 80), styleMask: .borderless, backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.contentView?.addSubview(view)
        view.layoutSubtreeIfNeeded()
        let pulse = try XCTUnwrap(view.dot.animation(forKey: LayerPulseView.key))
        XCTAssertEqual(pulse.repeatCount, .infinity); XCTAssertEqual(pulse.duration, 1.8, accuracy: 0.001)
        XCTAssertEqual(view.dot.position, CGPoint(x: 4, y: 4))
        view.removeFromSuperview()
        XCTAssertNil(view.dot.animation(forKey: LayerPulseView.key))
    }
    #endif

    func testSilentTerminalIsClosedAndAnAnsweringOneIsNot() async {
        var lost = 0
        await TerminalStreamClient.watchSilence(every: .milliseconds(5), wait: .milliseconds(30),
                                                ping: { try? await Task.sleep(for: .seconds(5)); return true }, lost: { lost += 1 })
        XCTAssertEqual(lost, 1)
        let answering = Task { await TerminalStreamClient.watchSilence(every: .milliseconds(5), wait: .milliseconds(500), ping: { true }, lost: { lost += 1 }) }
        try? await Task.sleep(for: .milliseconds(120))
        answering.cancel(); await answering.value
        XCTAssertEqual(lost, 1)
    }
}
