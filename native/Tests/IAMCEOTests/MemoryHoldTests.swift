import SwiftUI
import XCTest
@testable import IAMCEO

/// 오래 켜 둔 앱에 쌓이던 것들(12-26)이 다시 생기지 않는지 본다.
@MainActor final class MemoryHoldTests: XCTestCase {
    private static let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Sources/IAMCEO")

    /// Mac 에서 `.numericText()` 는 한 번 바뀔 때마다 글자 그림 0.4~1MB 를 시스템에 쌓는다. 숫자는 `ceRoll` 로 바꾼다.
    func testRollingDigitsAreWrittenInOnePlace() throws {
        // SecretaryHomeViews 는 iPhone 화면이다.
        let allowed = ["Motion.swift", "SecretaryHomeViews.swift"]
        let files = try XCTUnwrap(FileManager.default.enumerator(at: Self.sources, includingPropertiesForKeys: nil))
        var seen = 0
        for case let url as URL in files where url.pathExtension == "swift" && !allowed.contains(url.lastPathComponent) {
            seen += 1
            XCTAssertFalse(try String(contentsOf: url, encoding: .utf8).contains(".numericText("), "\(url.lastPathComponent): ceRoll 을 쓴다")
        }
        XCTAssertGreaterThan(seen, 100)
    }

    /// 새 글이 떠오르는 효과가 클로저를 들면 부르는 대화 화면과 그때의 글 목록이 행마다 남는다.
    func testArrivalEffectHoldsNoClosure() {
        for effect in [ChatArrivalEffect(id: "m", mine: false, in: ChatArrivals()), ChatArrivalEffect()] {
            for child in Mirror(reflecting: effect).children {
                XCTAssertFalse(String(describing: type(of: child.value)).contains("->"), child.label ?? "")
            }
        }
    }

    #if os(macOS)
    private final class SeenWindow: NSWindow {
        override var occlusionState: NSWindow.OcclusionState { .visible }
        override var isKeyWindow: Bool { true }
    }
    @Observable final class Count { var value = 1 }
    private struct Rolling: View {
        let count: Count
        let old: Bool
        var body: some View {
            let text = Text(verbatim: "+\(count.value)").font(.system(size: 12.5)).monospacedDigit()
            Group { if old { text.contentTransition(.numericText()) } else { text.ceRoll(count.value) } }
                .fixedSize().animation(CEMotion.change, value: count.value).frame(width: 200, height: 60)
        }
    }
    /// 숫자를 `times` 번 바꾼 뒤 앱이 쥔 할당이 는 양(바이트).
    private func growth(old: Bool, times: Int) async throws -> Int {
        let count = Count()
        let window = SeenWindow(contentRect: NSRect(x: -1000, y: 0, width: 200, height: 60), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: Rolling(count: count, old: old))
        window.orderFrontRegardless()
        defer { window.orderOut(nil); window.contentView = nil }
        func step() async throws { count.value = count.value % 9 + 1; try await Task.sleep(for: .milliseconds(330)) }
        for _ in 0..<5 { try await step() }
        let before = Self.allocated()
        for _ in 0..<times { try await step() }
        return Self.allocated() - before
    }
    private static func allocated() -> Int {
        var stats = malloc_statistics_t()
        malloc_zone_statistics(nil, &stats)
        return Int(stats.size_in_use)
    }

    func testRollingCountDoesNotPileUpGlyphs() async throws {
        let now = try await growth(old: false, times: 30)
        let before = try await growth(old: true, times: 30)
        print("숫자 30번: ceRoll \(now / 1024)KB, numericText \(before / 1024)KB")
        XCTAssertLessThan(now, 2 * 1024 * 1024)
        // 견줄 대상이 늘지 않으면 이 창에서는 움직임이 그려지지 않은 것이라 위의 통과도 뜻이 없다.
        try XCTSkipIf(before < 4 * 1024 * 1024, "이 환경에서는 움직임을 그리지 않는다")
    }
    #endif
}
