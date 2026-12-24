import XCTest
@testable import IAMCEO

/// 0.4.0 오른쪽 칸의 자리. 아무리 빠르게 눌러도 끝에는 마지막에 누른 칸 하나만 제자리에 있다.
@MainActor final class PanelTrackTests: XCTestCase {
    private func settled(_ track: PanelTrack, file: StaticString = #filePath, line: UInt = #line) async {
        await pollUntil("칸이 멈춘다", timeout: .seconds(5), file: file, line: line) { !track.busy }
    }
    private func inPlace(_ track: PanelTrack) -> [SidePanel] { track.place.filter { $0.value == 0 }.map(\.key) }

    func testEndsWithOnePanelInPlace() async {
        let track = PanelTrack(.now)
        var ends = 0
        track.ended = { ends += 1 }
        track.follow(.files, open: true, reduce: false)
        XCTAssertEqual(track.shown, .files); XCTAssertEqual(track.moving, [.now, .files]); XCTAssertEqual(track.place[.files], 1, "오른쪽 칸은 오른쪽에서")
        await settled(track)
        XCTAssertEqual(inPlace(track), [.files]); XCTAssertEqual(track.place[.now], -1); XCTAssertEqual(track.edge, 528); XCTAssertGreaterThan(ends, 0)
        track.follow(.inbox, open: true, reduce: false)
        XCTAssertEqual(track.place[.inbox], -1, "왼쪽 칸은 왼쪽에서")
        await settled(track)
        XCTAssertEqual(inPlace(track), [.inbox]); XCTAssertEqual(track.place[.files], 1)
    }

    func testReturningMidwayComesBackFromWhereItIs() async {
        let track = PanelTrack(.now)
        track.follow(.inbox, open: true, reduce: false)
        track.follow(.now, open: true, reduce: false)
        XCTAssertEqual(track.place[.now], 0, "있던 자리에서 이어진다")
        await settled(track)
        XCTAssertEqual(track.shown, .now); XCTAssertEqual(inPlace(track), [.now]); XCTAssertEqual(track.edge, 348)
    }

    /// 지금 → 자료로 가는 중에 결재함을 누르면, 왼쪽으로 나가던 '지금'과 왼쪽에서 들어오는 결재함이 겹치지 않는다.
    func testLeavingPanelMakesWayForOneFromItsSide() async {
        let track = PanelTrack(.now)
        track.follow(.files, open: true, reduce: false)
        await pollUntil("나가기 시작한다") { track.place[.now] == -1 }
        track.follow(.inbox, open: true, reduce: false)
        XCTAssertEqual(track.place[.inbox], -1); XCTAssertFalse(track.moving.contains(.now)); XCTAssertEqual(track.moving, [.files, .inbox])
        await settled(track)
        XCTAssertEqual(inPlace(track), [.inbox])
    }

    func testThreeQuickTapsKeepOnlyTheLast() async {
        let track = PanelTrack(.now)
        for panel in [SidePanel.inbox, .files, .status] { track.follow(panel, open: true, reduce: false) }
        await settled(track)
        XCTAssertEqual(track.shown, .status); XCTAssertEqual(inPlace(track), [.status]); XCTAssertTrue(track.moving.isEmpty)
        for turn in 0..<20 {
            track.follow(SidePanel.allCases[turn % 4], open: true, reduce: false)
            try? await Task.sleep(for: .milliseconds(20))
        }
        await settled(track)
        XCTAssertEqual(track.shown, .status); XCTAssertEqual(inPlace(track), [.status])
    }

    func testCloseAndReopenMidway() async {
        let track = PanelTrack(.now)
        track.follow(.now, open: false, reduce: false)
        XCTAssertFalse(track.isOpen); XCTAssertTrue(track.sliding)
        track.follow(.now, open: true, reduce: false)
        await settled(track)
        XCTAssertTrue(track.isOpen); XCTAssertEqual(track.openness, 1)
        track.follow(.now, open: false, reduce: false)
        await settled(track)
        XCTAssertEqual(track.openness, 0)
        // 닫힌 채 다른 칸으로 열면 내용은 이미 바뀐 채 들어온다.
        track.follow(.files, open: true, reduce: false)
        XCTAssertEqual(inPlace(track), [.files]); XCTAssertTrue(track.moving.isEmpty)
        await settled(track)
        XCTAssertEqual(track.openness, 1)
    }

    func testReduceMotionJumps() {
        let track = PanelTrack(.now)
        track.follow(.status, open: true, reduce: true)
        XCTAssertEqual(inPlace(track), [.status]); XCTAssertFalse(track.busy); XCTAssertEqual(track.edge, 528)
        track.jump(to: .now, open: false)
        XCTAssertEqual(track.openness, 0); XCTAssertEqual(track.edge, 348); XCTAssertFalse(track.busy)
    }
}
