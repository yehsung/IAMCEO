import CoreGraphics
import XCTest
@testable import IAMCEO

/// 0.3.1 대화 목록의 순수 규칙(화면 없이): 꼬리 나누기, 빈 화면 판정, 스스로 고치는 차례, 칸 크기 바뀜.
final class ChatThreadLayoutTests: XCTestCase {
    private enum Row: Equatable { case day(Int), message(Int) }
    private func isDay(_ row: Row) -> Bool { if case .day = row { true } else { false } }

    func testTailSplitKeepsOrderAndPullsTheDaySeparatorWithItsFirstMessage() {
        // 날짜 줄 1개 + 글 40개: 꼬리 30이면 앞 11행, 꼬리 30행이고 순서가 그대로다.
        let rows: [Row] = [.day(0)] + (1...40).map(Row.message)
        let plain = ChatThreadLayout.split(rows, isDay: isDay, tail: 30)
        XCTAssertEqual(plain.lazy.count, 11)
        XCTAssertEqual(plain.tail.count, 30)
        XCTAssertEqual(Array(plain.lazy) + Array(plain.tail), rows)
        XCTAssertEqual(plain.tail.first, .message(11))

        // 꼬리의 첫 행 바로 앞이 날짜 줄이면 그 줄을 꼬리로 당긴다(날짜와 그날 첫 글이 갈라지지 않는다).
        let days: [Row] = (1...20).map(Row.message) + [.day(1)] + (21...50).map(Row.message)
        let pulled = ChatThreadLayout.split(days, isDay: isDay, tail: 30)
        XCTAssertEqual(pulled.tail.count, 31)
        XCTAssertEqual(pulled.tail.first, .day(1))
        XCTAssertEqual(pulled.tail.dropFirst().first, .message(21))
        XCTAssertEqual(pulled.lazy.last, .message(20))
        XCTAssertEqual(Array(pulled.lazy) + Array(pulled.tail), days)

        // 꼬리의 첫 행이 날짜 줄이면 더 당기지 않는다.
        let startsWithDay: [Row] = (1...10).map(Row.message) + [.day(2)] + (11...39).map(Row.message)
        let exact = ChatThreadLayout.split(startsWithDay, isDay: isDay, tail: 30)
        XCTAssertEqual(exact.tail.first, .day(2))
        XCTAssertEqual(exact.tail.count, 30)
        XCTAssertEqual(ChatThreadLayout.eagerTail, 30)
    }

    /// 꼬리 행 수는 어림 높이로 정한다: 긴 카드가 이어지면 어림 합이 예산을 넘는 데까지(최소 1), 짧은 줄이면 30행까지.
    func testTailCountFollowsEstimatedHeight() {
        let budget = ChatThreadLayout.tailBudget(viewportHeight: 874)
        XCTAssertEqual(budget, 1800)
        XCTAssertEqual(ChatThreadLayout.tailBudget(viewportHeight: 0), 1800, "칸 크기를 모르면 900pt 로 본다")
        XCTAssertEqual(ChatThreadLayout.tailBudget(viewportHeight: 1200), 2400)
        // 짧은 줄(50pt) 100개: 위 한도 30.
        XCTAssertEqual(ChatThreadLayout.tailCount(Array(repeating: 50, count: 100), budget: budget) { $0 }, 30)
        // 긴 카드(800pt) 100개: 어림 합이 예산(1800)을 넘는 3행에서 멈춘다. 어림은 실제보다 작거나 같아 넘었으면 보이는 자리는 덮인다.
        // 예전 아래 한도 4 는 긴 보고 한 장(MarkdownText 약 0.06초)을 더 배치해 첫 그림을 늦췄다(검토 app-state-2).
        XCTAssertEqual(ChatThreadLayout.minimumTail, 1)
        XCTAssertEqual(ChatThreadLayout.tailCount(Array(repeating: 800, count: 100), budget: budget) { $0 }, 3)
        // 아주 긴 보고 하나가 예산을 혼자 넘으면 그 한 행만.
        XCTAssertEqual(ChatThreadLayout.tailCount(Array(repeating: 2400, count: 10), budget: budget) { $0 }, 1)
        // 중간(300pt): 1800 을 넘을 때까지 = 6행.
        XCTAssertEqual(ChatThreadLayout.tailCount(Array(repeating: 300, count: 100), budget: budget) { $0 }, 6)
        // 맨 아래부터 센다: 아래쪽이 짧고 위쪽이 길면 짧은 줄을 더 넣는다.
        let mixed: [CGFloat] = Array(repeating: 800, count: 50) + Array(repeating: 100, count: 10)
        XCTAssertEqual(ChatThreadLayout.tailCount(mixed, budget: budget) { $0 }, 11, "짧은 줄 10개(1000) + 긴 카드 1개(1800) → 11, 넘은 뒤 멈춤")
        XCTAssertEqual(ChatThreadLayout.tailCount([CGFloat](), budget: budget) { $0 }, 0)
        XCTAssertEqual(ChatThreadLayout.tailCount([CGFloat.nan, 10], budget: budget) { $0 }, 2, "어림이 이상해도 행 수 안에서 끝난다")
        // 글의 낮은 어림: 틀 + 줄바꿈 수 × 18.
        XCTAssertEqual(ChatThreadLayout.estimatedHeight(body: "한 줄", chrome: 36), 54)
        XCTAssertEqual(ChatThreadLayout.estimatedHeight(body: "## 결과\n- 하나\n- 둘", chrome: 56), 56 + 3 * 18)
    }

    func testShortThreadIsAllTail() {
        let rows: [Row] = [.day(0)] + (1...29).map(Row.message)
        let parts = ChatThreadLayout.split(rows, isDay: isDay)
        XCTAssertTrue(parts.lazy.isEmpty)
        XCTAssertEqual(Array(parts.tail), rows)
        let empty = ChatThreadLayout.split([Row](), isDay: isDay)
        XCTAssertTrue(empty.lazy.isEmpty && empty.tail.isEmpty)
        // 꼬리 0 이면 모두 앞쪽.
        let none = ChatThreadLayout.split(rows, isDay: isDay, tail: 0)
        XCTAssertEqual(none.lazy.count, rows.count)
        XCTAssertTrue(none.tail.isEmpty)
    }

    func testBlankMeansNoMessageRowOrReplyLineInsideTheViewport() {
        let height: CGFloat = 654
        let bottom = CGRect(x: 0, y: 653, width: 900, height: 1)
        // 맨 아래 표시만 보고된다(11-25·0.2.5 의 빈 화면 모양).
        XCTAssertTrue(ChatThreadLayout.isBlank(frames: ["history-bottom": bottom], viewportHeight: height, hasRows: true))
        // 날짜 줄·위 컨트롤만 보이는 것도 비었다.
        XCTAssertTrue(ChatThreadLayout.isBlank(frames: ["history-bottom": bottom, "day:2026-12-21": CGRect(x: 0, y: 100, width: 900, height: 20),
                                                        "history-top": CGRect(x: 0, y: 10, width: 900, height: 30)],
                                               viewportHeight: height, hasRows: true))
        // 글 행이 보이는 자리에 걸치면 비지 않았다.
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: ["history-bottom": bottom, "m:a": CGRect(x: 0, y: 600, width: 900, height: 120)],
                                                viewportHeight: height, hasRows: true))
        // 화면보다 긴 한 행이 걸쳐 있어도 비지 않았다.
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: ["m:long": CGRect(x: 0, y: -2000, width: 900, height: 4000)],
                                                viewportHeight: height, hasRows: true))
        // 답 줄만 보여도 비지 않았다.
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: ["history-bottom": bottom, ChatThreadLayout.replyLineRow: CGRect(x: 0, y: 580, width: 900, height: 30)],
                                                viewportHeight: height, hasRows: true))
        // 행이 모두 위로 지나갔다(maxY ≤ 0)거나 아래 밖에 있으면 비었다.
        XCTAssertTrue(ChatThreadLayout.isBlank(frames: ["history-bottom": bottom, "m:a": CGRect(x: 0, y: -300, width: 900, height: 300),
                                                        "m:b": CGRect(x: 0, y: 700, width: 900, height: 80)],
                                               viewportHeight: height, hasRows: true))
        // 높이 0 인 행(아직 배치 전)은 보인 것으로 치지 않는다.
        XCTAssertTrue(ChatThreadLayout.isBlank(frames: ["history-bottom": bottom, "m:a": CGRect(x: 0, y: 300, width: 900, height: 0)],
                                               viewportHeight: height, hasRows: true))
    }

    func testNotBlankWhileEmptyOrSizeUnknown() {
        let frames = ["history-bottom": CGRect(x: 0, y: 653, width: 900, height: 1)]
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: frames, viewportHeight: 654, hasRows: false), "빈 대화는 '아직 대화가 없습니다'가 맡는다")
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: frames, viewportHeight: 0, hasRows: true), "칸 크기를 아직 모른다")
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: frames, viewportHeight: .infinity, hasRows: true))
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: [:], viewportHeight: 654, hasRows: true), "위치 보고가 아직 없다")
    }

    func testHealTriesReadingThenBottomThenLatestAndStops() {
        var heal = ChatBlankHeal()
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .restoreReading)
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .followBottom)
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .jumpToLatest)
        XCTAssertTrue(heal.exhausted)
        XCTAssertNil(heal.next(blank: true, pinned: false, hasReading: true), "세 번 뒤에는 멈추고 기록만 남긴다")
        XCTAssertEqual(heal.attempts, 3)

        // 맨 아래에 붙어 있었거나 읽던 자리가 없으면 첫 번째도 맨 아래로.
        var pinned = ChatBlankHeal()
        XCTAssertEqual(pinned.next(blank: true, pinned: true, hasReading: true), .followBottom)
        XCTAssertEqual(pinned.next(blank: true, pinned: true, hasReading: true), .followBottom)
        XCTAssertEqual(pinned.next(blank: true, pinned: true, hasReading: true), .jumpToLatest)
        var noReading = ChatBlankHeal()
        XCTAssertEqual(noReading.next(blank: true, pinned: false, hasReading: false), .followBottom)
    }

    func testHealStartsOverWhenRowsShowAgain() {
        var heal = ChatBlankHeal()
        _ = heal.next(blank: true, pinned: false, hasReading: true)
        _ = heal.next(blank: true, pinned: false, hasReading: true)
        XCTAssertNil(heal.next(blank: false, pinned: false, hasReading: true), "행이 다시 보이면 할 일이 없다")
        XCTAssertEqual(heal.attempts, 0)
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .restoreReading, "다음 빈 화면은 처음부터")
        heal.reset()
        XCTAssertFalse(heal.exhausted)
        XCTAssertEqual(heal, ChatBlankHeal())
    }

    func testResizeCountsHeightAndWidthButNotJitter() {
        let base = CGSize(width: 945, height: 654)
        XCTAssertTrue(ChatThreadLayout.resized(from: base, to: CGSize(width: 945, height: 594)), "iPhone 메모 띠·입력칸·키보드")
        XCTAssertTrue(ChatThreadLayout.resized(from: base, to: CGSize(width: 644, height: 654)), "Mac 요청판 칸 300pt 여닫기")
        XCTAssertFalse(ChatThreadLayout.resized(from: base, to: CGSize(width: 945.3, height: 654.2)))
        XCTAssertFalse(ChatThreadLayout.resized(from: base, to: .zero), "사라지는 중")
        XCTAssertTrue(ChatThreadLayout.resized(from: .zero, to: base), "처음 크기를 받음")
    }
}
