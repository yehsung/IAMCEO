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
        // 위에 얹은 화면이 덮으면 멈추지만, 보이는 탭인 것은 그대로다.
        values.ceTabVisible = true; values.ceCovered = true
        XCTAssertFalse(values.ceMoves); XCTAssertTrue(values.ceTabVisible)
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
    #else
    /// 0.4.0(C8): iPhone 의 맥동도 레이어가 돌린다. 움직임의 값은 예전 SwiftUI 애니메이션(1.8초, 1 → 2.4배, 0.9 → 0, easeOut)과 같다.
    func testPulseRunsAsALayerAnimationAndStopsOffWindow() throws {
        let view = LayerPulseView(frame: CGRect(x: 0, y: 0, width: 8, height: 8))
        let color = Color.purple.opacity(0.45).resolve(in: EnvironmentValues()).cgColor
        view.show(color: color, size: 8)
        XCTAssertNil(view.dot.animation(forKey: LayerPulseView.key))
        XCTAssertEqual(view.dot.opacity, 0, "움직임이 걸리지 않으면 보이지 않는다")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 80, height: 80))
        window.addSubview(view)
        view.layoutIfNeeded()
        let pulse = try XCTUnwrap(view.dot.animation(forKey: LayerPulseView.key) as? CAAnimationGroup)
        XCTAssertEqual(pulse.repeatCount, .infinity); XCTAssertEqual(pulse.duration, 1.8, accuracy: 0.001)
        // SwiftUI 의 easeOut 과 같은 곡선: (0, 0) → (0.58, 1).
        let curve = try XCTUnwrap(pulse.timingFunction)
        var first: [Float] = [9, 9], second: [Float] = [9, 9]
        curve.getControlPoint(at: 1, values: &first); curve.getControlPoint(at: 2, values: &second)
        XCTAssertEqual(first, [0, 0]); XCTAssertEqual(second, [0.58, 1])
        XCTAssertFalse(pulse.isRemovedOnCompletion)
        let parts = try XCTUnwrap(pulse.animations as? [CABasicAnimation])
        XCTAssertEqual(parts.map(\.keyPath), ["transform.scale", "opacity"])
        XCTAssertEqual(parts.map { $0.fromValue as? Double }, [1, 0.9])
        XCTAssertEqual(parts.map { $0.toValue as? Double }, [2.4, 0])
        XCTAssertEqual(view.dot.position, CGPoint(x: 4, y: 4))
        XCTAssertEqual(view.dot.bounds.size, CGSize(width: 8, height: 8)); XCTAssertEqual(view.dot.cornerRadius, 4)
        XCTAssertEqual(view.dot.backgroundColor, color)
        XCTAssertFalse(view.isUserInteractionEnabled); XCTAssertFalse(view.clipsToBounds)
        // 앱이 뒤에 갔다 오며 움직임이 걷혔으면 다시 건다.
        view.dot.removeAllAnimations()
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        XCTAssertNotNil(view.dot.animation(forKey: LayerPulseView.key))
        view.removeFromSuperview()
        XCTAssertNil(view.dot.animation(forKey: LayerPulseView.key))
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        XCTAssertNil(view.dot.animation(forKey: LayerPulseView.key), "창 밖에서는 걸지 않는다")
    }
    #endif

    #if os(iOS)
    /// 0.4.0(C8): 비서 모드의 대화 탭은 옆으로 밀려나는 0.32초 동안에는 아직 보이는 탭이다. 다 나간 뒤에야 움직임이 멈춘다.
    func testALeavingTabStaysVisibleUntilItIsGone() async {
        let probe = LeavingTabProbe()
        let window = HostWindow(LeavingTabHost(probe: probe), size: CGSize(width: 100, height: 100))
        defer { window.close() }
        await pollUntil("처음에는 보인다") { probe.seen == [true] }
        let left = ContinuousClock.now
        probe.selected = false
        await pollUntil("다 나가면 안 보인다") { probe.seen == [true, false] }
        XCTAssertGreaterThanOrEqual(ContinuousClock.now - left, LeavingTabHost.after, "밀려나는 동안에는 보인다")
        probe.selected = true
        await pollUntil("돌아오면 보인다") { probe.seen == [true, false, true] }
        // 나가다가 곧바로 돌아오면 한 번도 끊기지 않는다.
        probe.selected = false
        try? await Task.sleep(for: .milliseconds(50))
        probe.selected = true
        try? await Task.sleep(for: LeavingTabHost.after + .milliseconds(300))
        XCTAssertEqual(probe.seen, [true, false, true])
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

#if os(iOS)
@MainActor @Observable private final class LeavingTabProbe {
    var selected = true
    @ObservationIgnored var seen: [Bool] = []
}

private struct LeavingTabHost: View {
    static let after = Duration.milliseconds(600)
    let probe: LeavingTabProbe
    var body: some View {
        LeavingTabContent(probe: probe).modifier(TabVisibleUntilGone(selected: probe.selected, after: Self.after))
    }
}

private struct LeavingTabContent: View {
    @Environment(\.ceTabVisible) private var visible
    let probe: LeavingTabProbe
    var body: some View {
        Color.clear.onChange(of: visible, initial: true) { _, now in probe.seen.append(now) }
    }
}
#endif
