import XCTest
@testable import IAMCEO

/// 0.4.0 오른쪽 칸의 자리. 아무리 빠르게 눌러도 끝에는 마지막에 누른 칸 하나만 제자리에 있다.
@MainActor final class PanelTrackTests: XCTestCase {
    private func settled(_ track: PanelTrack, file: StaticString = #filePath, line: UInt = #line) async {
        await pollUntil("칸이 멈춘다", timeout: .seconds(5), file: file, line: line) { !track.busy }
    }
    private func inPlace(_ track: PanelTrack) -> [SidePanel] { track.place.filter { $0.value == 0 }.map(\.key) }

    func testEndsWithOnePanelInPlace() async {
        let track = PanelTrack(.aing)
        var ends = 0
        track.ended = { ends += 1 }
        track.follow(.files, open: true, reduce: false)
        XCTAssertEqual(track.shown, .files); XCTAssertEqual(track.moving, [.aing, .files]); XCTAssertEqual(track.place[.files], 1, "오른쪽 칸은 오른쪽에서")
        await settled(track)
        XCTAssertEqual(inPlace(track), [.files]); XCTAssertEqual(track.place[.aing], -1); XCTAssertEqual(track.edge, 456); XCTAssertGreaterThan(ends, 0)
        track.follow(.inbox, open: true, reduce: false)
        XCTAssertEqual(track.place[.inbox], -1, "왼쪽 칸은 왼쪽에서")
        await settled(track)
        XCTAssertEqual(inPlace(track), [.inbox]); XCTAssertEqual(track.place[.files], 1)
    }

    func testReturningMidwayComesBackFromWhereItIs() async {
        let track = PanelTrack(.aing)
        track.follow(.inbox, open: true, reduce: false)
        track.follow(.aing, open: true, reduce: false)
        XCTAssertEqual(track.place[.aing], 0, "있던 자리에서 이어진다")
        await settled(track)
        XCTAssertEqual(track.shown, .aing); XCTAssertEqual(inPlace(track), [.aing]); XCTAssertEqual(track.edge, 456)
    }

    /// 비서 칸 → 자료로 가는 중에 결재함을 누르면, 왼쪽으로 나가던 비서 칸과 왼쪽에서 들어오는 결재함이 겹치지 않는다.
    func testLeavingPanelMakesWayForOneFromItsSide() async {
        let track = PanelTrack(.aing)
        track.follow(.files, open: true, reduce: false)
        await pollUntil("나가기 시작한다") { track.place[.aing] == -1 }
        track.follow(.inbox, open: true, reduce: false)
        XCTAssertEqual(track.place[.inbox], -1); XCTAssertFalse(track.moving.contains(.aing)); XCTAssertEqual(track.moving, [.files, .inbox])
        await settled(track)
        XCTAssertEqual(inPlace(track), [.inbox])
    }

    func testThreeQuickTapsKeepOnlyTheLast() async {
        let track = PanelTrack(.aing)
        for panel in [SidePanel.inbox, .files, .status] { track.follow(panel, open: true, reduce: false) }
        await settled(track)
        XCTAssertEqual(track.shown, .status); XCTAssertEqual(inPlace(track), [.status]); XCTAssertTrue(track.moving.isEmpty)
        for turn in 0..<20 {
            track.follow(SidePanel.allCases[turn % 5], open: true, reduce: false)
            try? await Task.sleep(for: .milliseconds(20))
        }
        await settled(track)
        XCTAssertEqual(track.shown, .status); XCTAssertEqual(inPlace(track), [.status])
    }

    func testCloseAndReopenMidway() async {
        let track = PanelTrack(.aing)
        track.follow(.aing, open: false, reduce: false)
        XCTAssertFalse(track.isOpen); XCTAssertTrue(track.sliding)
        track.follow(.aing, open: true, reduce: false)
        await settled(track)
        XCTAssertTrue(track.isOpen); XCTAssertEqual(track.openness, 1)
        track.follow(.aing, open: false, reduce: false)
        await settled(track)
        XCTAssertEqual(track.openness, 0)
        // 닫힌 채 다른 칸으로 열면 내용은 이미 바뀐 채 들어온다.
        track.follow(.files, open: true, reduce: false)
        XCTAssertEqual(inPlace(track), [.files]); XCTAssertTrue(track.moving.isEmpty)
        await settled(track)
        XCTAssertEqual(track.openness, 1)
    }

    func testReduceMotionJumps() {
        let track = PanelTrack(.aing)
        track.follow(.status, open: true, reduce: true)
        XCTAssertEqual(inPlace(track), [.status]); XCTAssertFalse(track.busy); XCTAssertEqual(track.edge, 456)
        track.jump(to: .aing, open: false)
        XCTAssertEqual(track.openness, 0); XCTAssertEqual(track.edge, 456); XCTAssertFalse(track.busy)
    }

    /// 자료 하나를 열면 같은 자리에서 넓어지고, 목록으로 돌아오면 처음 폭이다.
    func testReadingAFileStretchesThePanel() async {
        let track = PanelTrack(.files)
        track.follow(.files, open: true, width: 696, reduce: false)
        XCTAssertEqual(track.goal, 696); XCTAssertTrue(track.stretching); XCTAssertTrue(track.moving.isEmpty, "칸이 바뀐 것이 아니다")
        await settled(track)
        XCTAssertEqual(track.edge, 696); XCTAssertEqual(inPlace(track), [.files])
        track.follow(.files, open: true, width: 456, reduce: false)
        await settled(track)
        XCTAssertEqual(track.edge, 456); XCTAssertEqual(track.goal, 456)
    }

    /// 자료를 읽다가 다른 칸을 누르면 폭과 칸이 함께 바뀌고, 넓은 칸만큼 밀려나 겹치지 않는다.
    func testLeavingAWidePanelSlidesByItsWidth() async {
        let track = PanelTrack(.files)
        track.jump(to: .files, open: true, width: 696)
        track.follow(.inbox, open: true, width: 456, reduce: false)
        XCTAssertEqual(track.stride, 696); XCTAssertEqual(track.goal, 456)
        await settled(track)
        XCTAssertEqual(track.edge, 456); XCTAssertEqual(inPlace(track), [.inbox])
        track.follow(.files, open: true, width: 696, reduce: false)
        track.follow(.inbox, open: true, width: 456, reduce: false)
        await settled(track)
        XCTAssertEqual(track.edge, 456, "넓어지다 되돌아와도 목록 폭이다"); XCTAssertEqual(track.shown, .inbox)
    }

    func testWindowDragFitsWithoutMotion() {
        let track = PanelTrack(.files)
        track.jump(to: .files, open: true, width: 696)
        track.fit(720)
        XCTAssertEqual(track.edge, 720); XCTAssertFalse(track.busy)
        track.follow(.files, open: true, width: 456, reduce: true)
        XCTAssertEqual(track.edge, 456); XCTAssertFalse(track.busy, "동작 줄이기는 바로 바꾼다")
    }
}
