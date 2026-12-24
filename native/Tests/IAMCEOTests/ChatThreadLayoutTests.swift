import CoreGraphics
import XCTest
@testable import IAMCEO

/// 0.3.1 대화 목록의 순수 규칙(화면 없이): 꼬리 나누기, 빈 화면 판정, 스스로 고치는 차례, 칸 크기 바뀜.
final class ChatThreadLayoutTests: XCTestCase {
    func testStepTowardFollowsTheOrderOfTheRows() {
        let rows = ["m:1", "m:2", "m:3", "m:4"], shown = ["m:2": CGRect(x: 0, y: 0, width: 9, height: 9), "m:3": CGRect(x: 0, y: 9, width: 9, height: 9)]
        XCTAssertEqual(ChatThreadLayout.stepToward("m:1", rows: rows, frames: shown, viewportHeight: 100), -80, accuracy: 0.01)
        XCTAssertEqual(ChatThreadLayout.stepToward("m:4", rows: rows, frames: shown, viewportHeight: 100), 80, accuracy: 0.01)
        XCTAssertEqual(ChatThreadLayout.stepToward("m:4", rows: rows, frames: ["history-bottom": .zero], viewportHeight: 100), 0, "보이는 글이 없다")
        XCTAssertEqual(ChatThreadLayout.stepToward("m:x", rows: rows, frames: shown, viewportHeight: 100), 0, "없는 글")
        XCTAssertEqual(ChatThreadLayout.stepToward("m:1", rows: rows, frames: shown, viewportHeight: 0), 0)
    }

    func testLostLatestWhenPinnedButAnOlderRowIsShown() {
        let bottom = CGRect(x: 0, y: 711, width: 900, height: 1)
        let old = ["history-bottom": bottom, "m:old": CGRect(x: 0, y: -75, width: 900, height: 417)]
        XCTAssertTrue(ChatThreadLayout.lostLatest(frames: old, viewportHeight: 712, lastRow: "m:new"), "마지막 글이 배치되지 않았다")
        XCTAssertFalse(ChatThreadLayout.isBlank(frames: old, viewportHeight: 712, hasRows: true), "옛 글이 보여 빈 화면 판정으로는 잡히지 않는다")
        XCTAssertTrue(ChatThreadLayout.lostLatest(frames: old.merging(["m:new": CGRect(x: 0, y: 2700, width: 900, height: 562)]) { a, _ in a },
                                                  viewportHeight: 712, lastRow: "m:new"), "마지막 글이 화면 아래에 있다")
        XCTAssertFalse(ChatThreadLayout.lostLatest(frames: old.merging(["m:new": CGRect(x: 0, y: -900, width: 900, height: 1558)]) { a, _ in a },
                                                   viewportHeight: 712, lastRow: "m:new"), "긴 마지막 글의 아래쪽이 보인다")
        XCTAssertTrue(ChatThreadLayout.lostLatest(frames: ["history-bottom": bottom, ChatThreadLayout.replyLineRow: CGRect(x: 0, y: 681, width: 900, height: 30)],
                                                  viewportHeight: 764, lastRow: "m:new"), "답 줄만 있고 글이 그려지지 않았다")
        XCTAssertTrue(ChatThreadLayout.lostLatest(frames: [:], viewportHeight: 712, lastRow: "m:new"), "아무것도 배치되지 않았다")
        XCTAssertFalse(ChatThreadLayout.lostLatest(frames: old, viewportHeight: 0, lastRow: "m:new"))
        XCTAssertFalse(ChatThreadLayout.lostLatest(frames: old, viewportHeight: 712, lastRow: nil))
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
        XCTAssertTrue(ChatThreadLayout.isBlank(frames: [:], viewportHeight: 654, hasRows: true), "글이 있는데 아무것도 배치되지 않았다")
    }

    func testHealTriesReadingThenBottomThenLatestAndStops() {
        var heal = ChatBlankHeal()
        XCTAssertEqual(heal.wait, .milliseconds(150))
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .restoreReading)
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .rebuild)
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .jumpToLatest)
        XCTAssertEqual(heal.wait, .milliseconds(300), "바쁜 기기에서는 새 목록이 자리를 잡을 때까지 더 기다린다")
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .rebuild)
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .jumpToLatest)
        XCTAssertEqual(heal.next(blank: true, pinned: false, hasReading: true), .rebuild)
        XCTAssertTrue(heal.exhausted)
        XCTAssertNil(heal.next(blank: true, pinned: false, hasReading: true), "여섯 번 뒤에는 멈추고 기록만 남긴다")
        XCTAssertEqual(heal.attempts, 6)

        // 맨 아래에 붙어 있었거나 읽던 자리가 없으면 첫 번째도 맨 아래로.
        var pinned = ChatBlankHeal()
        XCTAssertEqual(pinned.next(blank: true, pinned: true, hasReading: true), .followBottom)
        XCTAssertEqual(pinned.next(blank: true, pinned: true, hasReading: true), .rebuild)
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

    func testBurstStopsALoopAndStartsOverOnlyAfterQuiet() {
        var burst = ChatBurst(limit: 3)
        let start = ContinuousClock.now
        func at(_ ms: Int) -> ContinuousClock.Instant { start + .milliseconds(ms) }
        XCTAssertEqual([0, 8, 16, 24].map { burst.allows(now: at($0)) }, [true, true, true, false])
        // 값이 매번 달라도, 거절한 뒤에도 쉬지 않고 부르면 되살아나지 않는다.
        XCTAssertFalse((3...1000).contains { burst.allows(now: at($0 * 16)) })
        XCTAssertFalse(burst.allows(now: at(16_000 + 400)), "딱 400ms 는 아직 이어진 것")
        XCTAssertTrue(burst.allows(now: at(16_400 + 401)), "조용해진 뒤의 새 일")
        burst.reset()
        XCTAssertEqual((0..<4).map { burst.allows(now: at(16_810 + $0)) }, [true, true, true, false], "글이 바뀌면 처음부터")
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
