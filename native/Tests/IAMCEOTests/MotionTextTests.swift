import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0 움직임 규칙을 소스에서 지킨다: 새 화면에는 끝없이 도는 움직임이 없고, 시간 숫자는 CEMotion 한곳에만 는다.
final class MotionTextTests: XCTestCase {
    private static let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Sources/IAMCEO")
    /// 세 칸 화면의 파일.
    private static let desk = ["SecretaryDesk", "SidePanelFrame", "DeskHead", "DeskComposer", "NowPanel", "StatusPanel",
                               "InboxPanel", "FilePanelParts", "HostStatusCard"]

    private func code(_ url: URL) throws -> String {
        try String(contentsOf: url, encoding: .utf8).split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }.joined(separator: "\n")
    }
    private func matches(_ pattern: String, in text: String) throws -> Int {
        try NSRegularExpression(pattern: pattern).numberOfMatches(in: text, range: NSRange(text.startIndex..., in: text))
    }
    private static let timing = #"\.(spring|snappy|smooth|bouncy|linear|easeIn|easeOut|easeInOut)\((duration|response)"#

    func testDeskFilesNeverLoopForeverOrInventTimings() throws {
        for name in Self.desk {
            let text = try code(Self.sources.appendingPathComponent("Views/\(name).swift"))
            XCTAssertFalse(text.contains("repeatForever"), name)
            XCTAssertEqual(try matches(Self.timing, in: text), 0, "\(name): 시간은 CEMotion 에만 적는다")
            XCTAssertFalse(text.contains("makeFirstResponder(nil)"), "\(name): 조합 중인 한글이 끊긴다")
        }
    }

    /// 기준은 세 칸 화면의 네 칸을 모두 넣은 때의 수다. 줄이면 이 수도 함께 낮춘다.
    func testTimingsOutsideTheTokensDoNotGrow() throws {
        var count = 0
        let files = try XCTUnwrap(FileManager.default.enumerator(at: Self.sources, includingPropertiesForKeys: nil))
        for case let url as URL in files where url.pathExtension == "swift" && url.lastPathComponent != "Motion.swift" { count += try matches(Self.timing, in: code(url)) }
        XCTAssertLessThanOrEqual(count, 84)
    }

    @MainActor func testRememberedBlocksMatchAFreshReading() {
        let texts = ["", "한 줄", "# 제목\n\n- 하나\n- 둘\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |", "```swift\nlet a = 1\n```\n끝"]
        for text in texts + texts {
            XCTAssertEqual(MarkdownBlockCache.blocks(text), MarkdownBlock.parse(text), text)
        }
    }

    func testRelativeTextIsTheSameWordsAsBefore() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func iso(_ seconds: TimeInterval) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(-seconds)) }
        XCTAssertEqual(RelativeTimeStyle.waiting.text(iso(180), now: now), "3분째"); XCTAssertEqual(RelativeTimeStyle.waiting.text(iso(7200), now: now), "2시간째")
    }
}
